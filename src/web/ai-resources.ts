import { importBrowserNetworks } from "./browser-models.js";
import { element } from "./dom.js";

export function installAiResources() {
  const dialog = element<HTMLDialogElement>("ai-resources-dialog");
  const button = element<HTMLButtonElement>("import-browser-networks");
  const input = element<HTMLInputElement>("browser-network-files");
  const status = element("ai-import-status");
  const error = element("ai-import-error");
  element("import-ai-resources").onclick = () => dialog.showModal();
  button.onclick = () => input.click();
  input.onchange = async () => {
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (!files.length) return;
    button.disabled = true;
    status.textContent = "Checking networks…";
    error.textContent = "";
    try {
      const { imported, duplicates, errors } = await importBrowserNetworks(files);
      status.textContent = `Imported ${imported} network${imported === 1 ? "" : "s"}.`
        + (duplicates ? ` ${duplicates} already loaded.` : "");
      error.textContent = errors.join("\n");
    } finally {
      button.disabled = false;
    }
  };
}
