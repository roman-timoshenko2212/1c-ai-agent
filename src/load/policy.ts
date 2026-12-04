export type ReadOperation = "metadata" | "collection";

export interface LoadPolicy {
  execute<T>(operation: ReadOperation, read: () => Promise<T>): Promise<T>;
}

export const passthrough: LoadPolicy = {
  execute(_operation, read) {
    return read();
  },
};
