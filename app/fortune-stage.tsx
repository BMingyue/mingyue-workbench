"use client";

import { useEffect, useRef, useState } from "react";
import { FORTUNE_LOTS, type FortuneLot } from "./mingyue-fortune-data";
import { createScene, shakeMs } from "./fortune-scene";

type Props = {
  risingLot: FortuneLot | null;
  phase: "idle" | "shaking" | "rising" | "revealed";
  startedAt: number;
  onPointerDown: () => void;
  onPointerUp: () => void;
};

const labels = FORTUNE_LOTS.map((lot) => lot.numberLabel);

export function BambooStage({ phase, risingLot, startedAt, onPointerDown, onPointerUp }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [fallback, setFallback] = useState(false);
  const frame = useRef<() => void>(() => {});
  const drawing = useRef({ startedAt, risingLot });

  useEffect(() => {
    const view = canvas.current!;
    const background = view.parentElement!;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let scene: ReturnType<typeof createScene> = null;
    let request = 0;
    function stop() {
      cancelAnimationFrame(request);
      scene?.dispose();
      scene = null;
      background.style.removeProperty("--zoom");
    }
    function paint() {
      cancelAnimationFrame(request);
      if (!scene) return;
      const { startedAt, risingLot } = drawing.current;
      const elapsed = risingLot && !reduced.matches ? performance.now() - startedAt : 0;
      const zoom = scene.render(elapsed, risingLot?.id ?? 0) ?? 0;
      background.style.setProperty("--zoom", String(zoom));
      if (risingLot && !reduced.matches && elapsed < shakeMs + 1080) {
        request = requestAnimationFrame(paint);
      }
    }
    function resize() {
      scene?.resize();
      paint();
    }
    function initialize() {
      try {
        scene = createScene(view, labels);
        resize();
        setFallback(!scene);
      } catch (error) {
        console.warn("灵签三维场景加载失败", error);
        stop();
        setFallback(true);
      }
    }
    function lost(event: Event) {
      event.preventDefault();
      stop();
      setFallback(true);
    }
    frame.current = paint;
    initialize();
    const observer = new ResizeObserver(resize);
    observer.observe(view);
    view.addEventListener("webglcontextlost", lost);
    view.addEventListener("webglcontextrestored", initialize);
    reduced.addEventListener("change", paint);
    return () => {
      view.removeEventListener("webglcontextlost", lost);
      view.removeEventListener("webglcontextrestored", initialize);
      reduced.removeEventListener("change", paint);
      observer.disconnect();
      stop();
    };
  }, []);

  useEffect(() => {
    drawing.current = { startedAt, risingLot };
    frame.current();
  }, [startedAt, risingLot]);

  const closeup = phase === "rising" && risingLot;
  return (
    <div
      className={`fortune-stage fortune-phase-${phase}`}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerLeave={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <div
        className="fortune-scene"
        data-renderer={fallback ? "still" : "webgl2"}
        role="img"
        aria-label="朱漆实木签筒与三十二支描金竹签"
      >
        <canvas ref={canvas} aria-hidden="true" />
        {fallback && <img alt="" src="/assets/mingyue/fortune-still.png" />}
        {fallback && closeup && (
          <span className="fortune-fallback-number">{closeup.numberLabel}</span>
        )}
      </div>
      {closeup && (
        <div className="fortune-inscription" role="status">
          <span>{closeup.numberLabel}</span>
          <strong>{closeup.title}</strong>
        </div>
      )}
    </div>
  );
}
