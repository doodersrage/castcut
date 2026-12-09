export type StoredQueueExportConfig = {
  enabled?: boolean;
  dir?: string;
};

export type PublicQueueExportConfig = {
  persisted: boolean;
  enabled: boolean;
  dir: string;
  envDir: string;
  envWins: boolean;
  /** The saved Settings folder is not used (outside the data folder): why, and what to set. */
  refused?: string;
};
