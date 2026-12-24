// 主页挂到窗口里的临时界面。用原有关闭入口撤销 DOM、监听和订阅。
export type OverlayCleanup = "all" | "redraw" | "replaceAnchor";
type Overlay = { close: () => void; onRedraw?: () => void | Promise<void> };
const active = new WeakMap<Document, Set<Overlay>>();

export function trackOverlay(doc: Document, close: () => void, onRedraw?: Overlay["onRedraw"]): () => void {
  let overlays = active.get(doc);
  if (!overlays) active.set(doc, overlays = new Set());
  const overlay = { close, onRedraw };
  overlays.add(overlay);
  return () => overlays.delete(overlay);
}

export function closeOverlays(doc: Document, mode: OverlayCleanup = "all") {
  const overlays = active.get(doc);
  if (!overlays) return;
  for (const overlay of [...overlays].reverse()) {
    if (!overlays.has(overlay)) continue;
    if (mode !== "all" && overlay.onRedraw) {
      // 一轮重画通知一次；异步卡片落到页面时只清理期间新开的锚点浮层。
      if (mode === "redraw") {
        const result = overlay.onRedraw();
        result?.catch((e) => console.error("[咕咕] 弹窗刷新", e));
      }
    } else {
      overlays.delete(overlay);
      overlay.close();
    }
  }
}
