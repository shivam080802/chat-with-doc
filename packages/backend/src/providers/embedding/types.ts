export interface EmbeddingProvider {
  readonly name: string;
  readonly model: string;
  /** Must match the `chunks.embedding` vector column. */
  readonly dimensions: number;
  /** Embeds document chunks (retrieval-document task type where the vendor supports it). */
  embedDocuments(texts: string[]): Promise<number[][]>;
  /** Embeds a user question (retrieval-query task type where the vendor supports it). */
  embedQuery(text: string): Promise<number[]>;
}
