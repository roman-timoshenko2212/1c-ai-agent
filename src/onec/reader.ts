import { passthrough, type LoadPolicy, type ReadOperation } from "../load/policy.ts";

export interface Credentials {
  username: string;
  password: string;
}

export class OnecHttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`1C HTTP ${status}`);
    this.status = status;
  }
}

interface CollectionPage {
  value: Record<string, unknown>[];
  [annotation: string]: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isCollectionPage(value: unknown): value is CollectionPage {
  return isRecord(value) && Array.isArray(value.value) && value.value.every(isRecord);
}

/** Transport for a server-configured publication. Credentials belong to one call. */
export function createReader(publication: string, policy: LoadPolicy = passthrough, send = fetch, trustedHttpOrigin?: string) {
  const base = new URL(publication);
  const internalHttp = base.protocol === "http:" && base.origin === trustedHttpOrigin;
  if ((!internalHttp && base.protocol !== "https:") || base.username || base.password || base.search || base.hash) {
    throw new Error("Expected an HTTPS publication URL without credentials, query or fragment");
  }
  base.pathname = base.pathname.replace(/\/?$/, "/");

  function read<T>(operation: ReadOperation, url: URL, credentials: Credentials | undefined,
    consume: (response: Response) => Promise<T>, signal?: AbortSignal) {
    return policy.execute(operation, async () => {
      const headers = new Headers({ Accept: operation === "metadata" ? "application/xml" : "application/json" });
      if (credentials) {
        if (credentials.username.includes(":")) throw new OnecHttpError(401);
        const basic = Buffer.from(`${credentials.username}:${credentials.password}`, "utf8").toString("base64");
        headers.set("Authorization", `Basic ${basic}`);
      }
      const response = await send(url, {
        method: "GET",
        headers,
        redirect: "error",
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new OnecHttpError(response.status);
      }
      return consume(response);
    });
  }

  function page(url: URL, query: Readonly<Record<string, string>>, credentials: Credentials, signal?: AbortSignal) {
    const params = new URLSearchParams({ ...query, "$format": "json" });
    url.search = params.toString().replaceAll("+", "%20");
    return read("collection", url, credentials, async response => {
      const body: unknown = await response.json();
      if (!isCollectionPage(body)) throw new Error("Expected an OData v3 collection with a value array");
      return body;
    }, signal);
  }

  return {
    async metadata(credentials?: Credentials, signal?: AbortSignal) {
      return read("metadata", new URL("$metadata", base), credentials, response => response.text(), signal);
    },
    async collection(entity: string, query: Readonly<Record<string, string>>, credentials: Credentials, signal?: AbortSignal) {
      // The entity and OData query come from the server-side query planner.
      if (!/^[\p{L}_][\p{L}\p{N}_]*$/u.test(entity)) throw new Error("Invalid entity set");
      return page(new URL(entity, base), query, credentials, signal);
    },
    balance(entity: string, date: string, filters: string, dimensions: string[], fields: string[], credentials: Credentials, signal?: AbortSignal) {
      if (!/^AccumulationRegister_[\p{L}\p{N}_]+$/u.test(entity) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(date)) throw new Error("Invalid balance operation");
      const literal = (text: string) => "'" + encodeURIComponent(text.replaceAll("'","''")) + "'";
      const method = "Balance(Period=datetime'" + date + "',Condition=" + literal(filters) + ",Dimensions=" + literal(dimensions.join(",")) + ")";
      return page(new URL(entity + "/" + method, base), { "$select": fields.join(","), "$top": "51" }, credentials, signal);
    },
  };
}
