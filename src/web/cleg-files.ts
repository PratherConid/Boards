import { withClegFonts } from "../core/cleg/index.js";

export function withBrowserClegFonts<T>(run: () => T): Promise<T> {
  return withClegFonts(run, async font => {
    const response = await fetch(`/fonts/cleg/${font}.ttf`);
    if (!response.ok) throw new Error(`Could not load the Cleg font '${font}'.`);
    return response.arrayBuffer();
  });
}
