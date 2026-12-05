"use client";

import { ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  canZoomIn,
  doubleTapView,
  identityView,
  isDoubleTap,
  isZoomed,
  panView,
  pinchView,
  stepScale,
  zoomAround,
  type Point,
  type Size,
  type ZoomView,
} from "@/lib/image-zoom";
import { cn } from "@/lib/utils";

type ZoomState = { key: number; view: ZoomView; smooth: boolean };

/**
 * The zoom of the photo that is showing in the post viewer. `key` is the position of that photo: moving to another photo
 * (arrows, keys, a swipe) starts it unzoomed, like Facebook's viewer, without an effect that has to reset anything.
 * `image` is the photo's own size, which the pan limits need.
 */
export function useImageZoom(key: number, image?: Size | null) {
  const [state, setState] = useState<ZoomState>({ key, view: identityView, smooth: false });
  const current = state.key === key ? state : { key, view: identityView, smooth: false };

  // What the event handlers read. They are kept up to date after every render, and written at once by `commit`, so two
  // pointer events that arrive before React has rendered still build on each other.
  const live = useRef({ key, view: current.view, image });
  useEffect(() => {
    live.current = { key, view: current.view, image };
  });
  const pane = useRef<HTMLDivElement | null>(null);

  /** The active photo's frame is the one that gets measured. */
  const attachPane = useCallback((element: HTMLDivElement | null) => {
    pane.current = element;
  }, []);

  const commit = useCallback((view: ZoomView, smooth: boolean) => {
    live.current = { ...live.current, view };
    setState({ key: live.current.key, view, smooth });
  }, []);

  /** The active photo's frame. Null while the viewer is hidden (no size to work with). */
  const measure = useCallback((): (Size & { left: number; top: number }) | null => {
    const node = pane.current;
    if (!node) return null;
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 ? { width: rect.width, height: rect.height, left: rect.left, top: rect.top } : null;
  }, []);

  const zoomStep = useCallback(
    (direction: 1 | -1) => {
      const box = measure();
      if (!box) return;
      const view = live.current.view;
      commit(zoomAround(view, stepScale(view.scale, direction), { x: 0, y: 0 }, box, live.current.image), true);
    },
    [commit, measure],
  );

  const reset = useCallback(() => commit(identityView, true), [commit]);

  return {
    view: current.view,
    smooth: current.smooth,
    attachPane,
    live,
    commit,
    measure,
    zoomIn: useCallback(() => zoomStep(1), [zoomStep]),
    zoomOut: useCallback(() => zoomStep(-1), [zoomStep]),
    reset,
  };
}
export type ImageZoom = ReturnType<typeof useImageZoom>;

type Tracked = Point & { type: string };

/**
 * Wraps one photo of the post viewer and lets it be zoomed and moved. Only the photo that is showing (`active`) listens;
 * the others are just wrapped, so moving between photos never reloads one.
 *
 * - Two fingers pinch (and move) the photo; a double tap or double click zooms in on the spot and, when zoomed, back out.
 * - One finger or the mouse drags the photo once it is zoomed in.
 * - A trackpad pinch (ctrl + wheel) zooms, and the wheel / two-finger scroll moves a zoomed photo.
 *
 * `touch-action` is not fixed: while the photo is not zoomed it only allows panning, so the carousel's own swipe between
 * photos still works and the page does not get pinched; the pinch itself comes to this component. Once zoomed it is `none`
 * so a one-finger drag moves the photo instead of the carousel.
 */
export function ZoomPane({ zoom, active, children }: { zoom: ImageZoom; active: boolean; children: React.ReactNode }) {
  const node = useRef<HTMLDivElement | null>(null);
  const pointers = useRef(new Map<number, Tracked>());
  const gesture = useRef<
    | { mode: "pan"; view: ZoomView; origin: Point }
    | { mode: "pinch"; view: ZoomView; mid: Point; distance: number }
    | null
  >(null);
  const tap = useRef<{ id: number; time: number; x: number; y: number; moved: boolean } | null>(null);
  const lastTap = useRef<{ time: number; x: number; y: number } | null>(null);

  const { attachPane, live, commit, measure } = zoom;
  // The hook measures whichever pane is active. React detaches the old active pane's ref before it attaches the new one's.
  const setNode = useCallback(
    (element: HTMLDivElement | null) => {
      node.current = element;
      if (active) attachPane(element);
    },
    [active, attachPane],
  );

  // A frame-centred point from client coordinates.
  const local = useCallback(
    (clientX: number, clientY: number, box: { width: number; height: number; left: number; top: number }): Point => ({
      x: clientX - box.left - box.width / 2,
      y: clientY - box.top - box.height / 2,
    }),
    [],
  );

  const startGesture = useCallback(() => {
    const box = measure();
    const points = [...pointers.current.values()];
    if (!box) {
      gesture.current = null;
      return;
    }
    const view = live.current.view;
    if (points.length >= 2) {
      const [a, b] = points;
      gesture.current = {
        mode: "pinch",
        view,
        mid: local((a.x + b.x) / 2, (a.y + b.y) / 2, box),
        distance: Math.hypot(a.x - b.x, a.y - b.y),
      };
    } else if (points.length === 1 && isZoomed(view)) {
      gesture.current = { mode: "pan", view, origin: { x: points[0].x, y: points[0].y } };
    } else {
      gesture.current = null;
    }
  }, [live, local, measure]);

  // Wheel events cannot be cancelled from React's own (passive) listener, so this one is added by hand.
  useEffect(() => {
    const element = node.current;
    if (!active || !element) return;
    const onWheel = (event: WheelEvent) => {
      const view = live.current.view;
      const box = measure();
      if (!box) return;
      if (event.ctrlKey) {
        // A trackpad pinch arrives as ctrl + wheel; so does ctrl + mouse wheel. Either way the page must not zoom.
        event.preventDefault();
        const factor = Math.exp(-event.deltaY * 0.01);
        commit(zoomAround(view, view.scale * factor, local(event.clientX, event.clientY, box), box, live.current.image), false);
      } else if (isZoomed(view)) {
        event.preventDefault();
        commit(panView(view, -event.deltaX, -event.deltaY, box, live.current.image), false);
      }
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [active, commit, live, local, measure]);

  // When the photo stops being the active one, nothing of an unfinished gesture is carried over.
  useEffect(() => {
    if (active) return;
    pointers.current.clear();
    gesture.current = null;
    tap.current = null;
    lastTap.current = null;
  }, [active]);

  const view = active ? zoom.view : identityView;
  const zoomed = isZoomed(view);

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (!active || (event.pointerType === "mouse" && event.button !== 0)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY, type: event.pointerType });
    if (pointers.current.size === 1) {
      tap.current = { id: event.pointerId, time: event.timeStamp, x: event.clientX, y: event.clientY, moved: false };
    } else {
      tap.current = null;
      lastTap.current = null;
    }
    if (zoomed || pointers.current.size >= 2) {
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // A pointer that is already gone cannot be captured; the gesture just does not start.
      }
    }
    startGesture();
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const known = pointers.current.get(event.pointerId);
    if (!active || !known) return;
    known.x = event.clientX;
    known.y = event.clientY;
    if (tap.current && tap.current.id === event.pointerId && Math.hypot(event.clientX - tap.current.x, event.clientY - tap.current.y) > 8) {
      tap.current.moved = true;
    }
    const current = gesture.current;
    const box = measure();
    if (!current || !box) return;
    const image = live.current.image;
    if (current.mode === "pinch") {
      const [a, b] = [...pointers.current.values()];
      if (!a || !b) return;
      const mid = local((a.x + b.x) / 2, (a.y + b.y) / 2, box);
      commit(pinchView(current.view, current.mid, current.distance, mid, Math.hypot(a.x - b.x, a.y - b.y), box, image), false);
    } else {
      commit(panView(current.view, event.clientX - current.origin.x, event.clientY - current.origin.y, box, image), false);
    }
  }

  function endPointer(event: React.PointerEvent<HTMLDivElement>, cancelled: boolean) {
    if (!pointers.current.delete(event.pointerId)) return;
    const wasTap = tap.current;
    tap.current = null;
    if (!cancelled && wasTap && wasTap.id === event.pointerId && !wasTap.moved && pointers.current.size === 0) {
      const second = { time: event.timeStamp, x: event.clientX, y: event.clientY };
      const box = measure();
      if (lastTap.current && isDoubleTap(lastTap.current, second) && box) {
        lastTap.current = null;
        commit(doubleTapView(live.current.view, local(event.clientX, event.clientY, box), box, live.current.image), true);
      } else {
        lastTap.current = second;
      }
    }
    // A finger left a pinch: the one that stays carries on as a drag from where it is now.
    startGesture();
  }

  return (
    <div
      ref={setNode}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(event) => endPointer(event, false)}
      onPointerCancel={(event) => endPointer(event, true)}
      onLostPointerCapture={(event) => endPointer(event, true)}
      className={cn("relative h-full w-full overflow-hidden", active && zoomed && "cursor-grab select-none active:cursor-grabbing")}
      style={active ? { touchAction: zoomed ? "none" : "pan-x pan-y" } : undefined}
      data-testid={active ? "zoom-pane" : undefined}
    >
      <div
        className={cn("h-full w-full will-change-transform", zoom.smooth && active && "transition-transform duration-200 ease-out motion-reduce:transition-none")}
        style={{ transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.scale})` }}
        data-testid={active ? "zoom-content" : undefined}
        data-scale={active ? view.scale.toFixed(3) : undefined}
      >
        {children}
      </div>
    </div>
  );
}

const zoomButton =
  "flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm transition duration-150 hover:bg-neutral-700/85 focus-visible:outline-white motion-safe:active:scale-95 disabled:pointer-events-none disabled:opacity-40";

/**
 * Floating Zoom in / Zoom out buttons. They are for a mouse, so they only exist from `md` up; on a phone the pinch and
 * double tap do the job and nothing covers the photo. The photo stage is black in both themes, so the buttons use the same
 * dark discs as the viewer's close button and keep their contrast in light and dark mode.
 */
export function ZoomControls({ zoom, disabled = false }: { zoom: ImageZoom; disabled?: boolean }) {
  return (
    <div role="group" aria-label="Zoom" className="absolute bottom-3 right-3 z-10 hidden gap-2 md:flex">
      <button type="button" onClick={zoom.zoomOut} disabled={disabled || !isZoomed(zoom.view)} aria-label="Zoom out" title="Zoom out" className={zoomButton}>
        <ZoomOut aria-hidden="true" className="h-5 w-5" />
      </button>
      <button type="button" onClick={zoom.zoomIn} disabled={disabled || !canZoomIn(zoom.view)} aria-label="Zoom in" title="Zoom in" className={zoomButton}>
        <ZoomIn aria-hidden="true" className="h-5 w-5" />
      </button>
    </div>
  );
}
