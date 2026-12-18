import { readCheckpoint } from "../ai/checkpoint.js";
import { ModelIndex } from "../ai/model-library.js";

// The tab owns the files. Matches only keep the selected content IDs.
const index = new ModelIndex();
export const browserModels = index.byGame;
const changes = new EventTarget();

export function onBrowserModelsChanged(refresh: () => void) {
  changes.addEventListener("change", refresh);
}

export async function importBrowserNetworks(files: readonly File[]) {
  let imported = 0, duplicates = 0;
  const errors: string[] = [];
  for (const file of files) {
    try {
      const model = readCheckpoint(new Uint8Array(await file.arrayBuffer()), file.name);
      if (index.add(model)) imported++;
      else duplicates++;
    } catch (error) {
      errors.push(`${file.name} — ${(error as Error).message}`);
    }
  }
  if (imported) changes.dispatchEvent(new Event("change"));
  return { imported, duplicates, errors };
}
