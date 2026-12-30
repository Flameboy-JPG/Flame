import { expect, test } from "bun:test";
import {
  MAX_WORKSPACES,
  MAX_WORKSPACE_TABS,
  addressesToSave,
  normalizeWorkspaces,
  saveWorkspace,
  type Workspace,
} from "./workspaces";

const ws = (id: string, name: string, tabs = ["https://a.com"]): Workspace => ({ id, name, tabs });

test("stored workspaces are cleaned", () => {
  expect(normalizeWorkspaces(undefined)).toEqual([]);
  expect(
    normalizeWorkspaces([ws("1", "Study"), { id: "2", name: "x" }, { id: "3", name: "Empty", tabs: [] }, null]),
  ).toEqual([ws("1", "Study")]);
  const many = Array.from({ length: MAX_WORKSPACE_TABS + 3 }, (_, i) => `https://${i}.com`);
  expect(normalizeWorkspaces([ws("1", "Big", many)])[0].tabs).toHaveLength(MAX_WORKSPACE_TABS);
});

test("blank new tabs and repeats are not saved", () => {
  expect(addressesToSave(["flame://home", "https://a.com", "https://a.com", "flame://music"], "flame://home")).toEqual([
    "https://a.com",
    "flame://music",
  ]);
  expect(
    addressesToSave(
      ["flame://home", "flame://browser", "https://a.com"],
      ["flame://home", "flame://browser"],
    ),
  ).toEqual(["https://a.com"]);
});

test("saving adds, overwrites a taken name and refuses empty or full", () => {
  const one = saveWorkspace([], " Study ", ["https://a.com"], "1");
  expect(one).toEqual([ws("1", "Study")]);
  expect(saveWorkspace(one!, "study", ["https://b.com"], "2")).toEqual([ws("1", "study", ["https://b.com"])]);
  expect(saveWorkspace([], "", ["https://a.com"], "1")).toBeNull();
  expect(saveWorkspace([], "Study", [], "1")).toBeNull();
  const full = Array.from({ length: MAX_WORKSPACES }, (_, i) => ws(String(i), `W${i}`));
  expect(saveWorkspace(full, "New", ["https://a.com"], "x")).toBeNull();
});
