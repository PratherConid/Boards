export const panelTabs = ["history", "game", "ai", "chat"] as const;
type PanelTab = typeof panelTabs[number];
type Side = "games" | "panel";
type Layer = Side | "expanded" | null;
type Space = "wide" | "split" | "compact";

/** Navigation is tab-local. A change in available space never changes the selected task. */
export class Workspace {
  private readonly dock = { games: true, panel: true };
  private layer: Layer = null;
  private tab: PanelTab = "history";
  private focused = false;
  private request?: string;
  private opening = 0;

  constructor(private space: Space) {}

  private canDock(side: Side): boolean {
    return this.space === "wide" || (side === "panel" && this.space === "split");
  }

  get view() {
    const layer = this.focused ? null : this.layer;
    const front = layer === "expanded" ? "panel" : layer;
    const side = (name: Side) => {
      const docked = this.canDock(name) && this.dock[name];
      const visible = !this.focused && (docked || front === name);
      return { docked, visible, interactive: visible && (!front || front === name) };
    };
    return { tab: this.tab, focused: this.focused, layer, front, games: side("games"), panel: side("panel") };
  }

  resize(space: Space, active?: Side): void {
    this.space = space;
    if (this.layer && this.layer !== "expanded" && this.canDock(this.layer)) {
      this.dock[this.layer] = true;
      this.layer = null;
    }
    // Keep a focused field reachable when a dock becomes an overlay, e.g. on keyboard resize.
    const keep = active ?? (this.request ? "panel" : undefined);
    if (!this.layer && keep && !this.canDock(keep)) this.layer = keep;
  }

  toggle(side: Side): void {
    if (this.view[side].interactive) {
      this.close(side);
      return;
    }
    this.request = undefined;
    this.layer = this.canDock(side) ? null : side;
    if (!this.layer) this.dock[side] = true;
  }

  close(side: Side): void {
    this.request = undefined;
    this.layer = null;
    if (this.canDock(side)) this.dock[side] = false;
  }

  expand(): void {
    this.request = undefined;
    if (this.layer !== "expanded") this.layer = "expanded";
    else if (this.canDock("panel")) {
      this.dock.panel = true;
      this.layer = null;
    } else this.layer = "panel";
  }

  dismiss(): void {
    this.request = undefined;
    this.layer = null;
  }

  focus(active: boolean): void {
    this.focused = active;
  }

  select(tab: PanelTab): void {
    this.request = undefined;
    this.tab = tab;
  }

  /** Imports and remote opens compete for the same board. A newer choice takes priority. */
  beginOpen(): () => boolean {
    const attempt = ++this.opening;
    return () => this.opening === attempt;
  }

  cancelOpen(): void {
    this.opening++;
  }

  /** Only a deliberate open can take the player to a request. Background updates cannot. */
  openBoard(request?: string): void {
    this.cancelOpen();
    this.dismiss();
    if (request === undefined) return;
    this.request = request;
    this.tab = "game";
    if (this.canDock("panel")) this.dock.panel = true;
    else this.layer = "panel";
  }

  resolve(request: string): boolean {
    if (this.request !== request) return false;
    this.dismiss();
    return true;
  }
}
