export interface Tab {
  id: number;
  title: string;
  favicon: string;
  url: string;
  isInternal?: boolean;
  internalPath?: string;
}

export interface BookmarkEntry {
  url: string;
  name: string;
}
