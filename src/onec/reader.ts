import { passthrough, type LoadPolicy, type ReadOperation } from "../load/policy.ts";

export interface Credentials {
  username: string;
  password: string;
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
export function createReader(publication: string, policy: LoadPolicy = passthrough, send = fetch) {
  const base = new URL(publication);
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) {
    throw new Error("Expected an HTTPS publication URL without credentials, query or fragment");
  }
  base.pathname = base.pathname.replace(/\/?$/, "/");

  function read<T>(operation: ReadOperation, url: URL, credentials: Credentials,
    consume: (response: Response) => Promise<T>, signal?: AbortSignal) {
    return policy.execute(operation, async () => {
      const basic = Buffer.from(`${credentials.username}:${credentials.password}`, "utf8").toString("base64");
      const response = await send(url, {
        method: "GET",
        headers: {
          Authorization: `Basic ${basic}`,
          Accept: operation === "metadata" ? "application/xml" : "application/json",
        },
        redirect: "error",
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`1C HTTP ${response.status}`);
      }
      return consume(response);
    });
  }

  return {
    async metadata(credentials: Credentials, signal?: AbortSignal) {
      return read("metadata", new URL("$metadata", base), credentials, response => response.text(), signal);
    },
    async collection(entity: string, query: Readonly<Record<string, string>>, credentials: Credentials, signal?: AbortSignal) {
      // The entity and OData query come from the server-side query planner.
      if (!/^[\p{L}_][\p{L}\p{N}_]*$/u.test(entity)) throw new Error("Invalid entity set");
      const url = new URL(entity, base);
      const params = new URLSearchParams({ ...query, "$format": "json" });
      url.search = params.toString().replaceAll("+", "%20");
      return read("collection", url, credentials, async response => {
        const page: unknown = await response.json();
        if (!isCollectionPage(page)) {
          throw new Error("Expected an OData v3 collection with a value array");
        }
        return page;
      }, signal);
    },
  };
}
