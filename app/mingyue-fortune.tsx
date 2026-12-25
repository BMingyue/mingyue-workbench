"use client";

import { useEffect, useRef, useState } from "react";
import {
  clearDailyFortune,
  drawFortune,
  FORTUNE_LOTS,
  getFortuneCalendar,
  readDailyFortune,
  saveDailyFortune,
  type FortuneGradeCode,
  type FortuneLot,
} from "./mingyue-fortune-data";
import { playMingyueSound } from "./mingyue-sound";
import { BambooStage } from "./fortune-stage";
import { drawMs, shakeMs } from "./fortune-scene";
import "./mingyue-fortune.css";

type FortunePhase = "idle" | "shaking" | "rising" | "revealed";
type Override = {
  mode: "normal" | "supreme" | "grade" | "lotId";
  gradeCode: FortuneGradeCode;
  lotId: number;
};

const defaultOverride: Override = { mode: "normal", gradeCode: "supreme", lotId: 1 };
const gradeOptions: Array<[FortuneGradeCode, string]> = [
  ["supreme", "上上签"],
  ["auspicious", "上吉"],
  ["good", "中上"],
  ["neutral", "中平"],
  ["caution", "中下"],
  ["humble", "下签"],
];

function formatGradeColor(code: FortuneGradeCode) {
  if (code === "supreme") return "#b54a3d";
  if (code === "auspicious") return "#b47a37";
  if (code === "humble") return "#6c6970";
  return "#4b7b72";
}

export function FortuneEntryButton({
  onOpen,
  lot,
}: {
  onOpen: () => void;
  lot: FortuneLot | null;
}) {
  return (
    <button type="button" className="fortune-entry-button" onClick={onOpen} data-fortune-entry>
      <span className="fortune-entry-mark" aria-hidden="true">
        签
      </span>
      <span>{lot ? `${lot.grade} · 今日灵签` : "明月灵签 · 求今日签"}</span>
    </button>
  );
}

function StarRating({ score }: { score: number }) {
  return (
    <span className="fortune-stars" aria-label={`${score}星`}>
      {"★★★★★".split("").map((star, i) => (
        <i key={i} className={i < score ? "on" : ""}>
          {star}
        </i>
      ))}
    </span>
  );
}

function FortuneSlip({
  lot,
  calendar,
}: {
  lot: FortuneLot;
  calendar: ReturnType<typeof getFortuneCalendar>;
}) {
  return (
    <div className="fortune-slip" data-fortune-slip>
      <div className="fortune-slip-ribbon">明月灵签 · {lot.numberLabel}</div>
      <div className="fortune-slip-heading">
        <div>
          <span
            className="fortune-grade"
            style={{ backgroundColor: formatGradeColor(lot.gradeCode) }}
          >
            {lot.grade}
          </span>
          <h2>{lot.title}</h2>
          <p>{lot.hexagram}</p>
        </div>
        <span className="fortune-slip-seal" aria-hidden="true">
          {lot.grade}
        </span>
      </div>
      <div className="fortune-sutra">
        <span>{lot.element}</span>
        <span>
          {calendar.solarTerm} · {calendar.solarTermNote}
        </span>
        <span>{calendar.ganzhiDay}</span>
      </div>
      <div className="fortune-poem">
        {lot.poem.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
      <div className="fortune-reading-grid">
        <section>
          <h3>签解</h3>
          <p>{lot.interpretation}</p>
          <p className="fortune-allusion">{lot.allusion}</p>
        </section>
        <section>
          <h3>经商心法</h3>
          <p>{lot.commerceNote}</p>
        </section>
      </div>
      <div className="fortune-yi-ji">
        <section>
          <h3>今日宜</h3>
          <div>
            {lot.yi.map((item) => (
              <span key={item}>◇ {item}</span>
            ))}
          </div>
        </section>
        <section>
          <h3>今日忌</h3>
          <div>
            {lot.ji.map((item) => (
              <span key={item}>× {item}</span>
            ))}
          </div>
        </section>
      </div>
      <div className="fortune-dimensions">
        {Object.values(lot.dimensions).map((item) => (
          <div key={item.label}>
            <div className="fortune-dimension-label">
              <span>{item.label}</span>
              <StarRating score={item.score} />
            </div>
            <small>{item.comment}</small>
          </div>
        ))}
      </div>
      <div className="fortune-lucky">
        <div>
          <span className="fortune-color-chip" style={{ backgroundColor: lot.lucky.colorHex }} />
          <strong>开运色 · {lot.lucky.colorName}</strong>
        </div>
        <span>吉时 · {lot.lucky.hour}</span>
        <span>财神吉位 · {calendar.wealthDirection}</span>
        <span>喜神吉位 · {calendar.joyDirection}</span>
        <span>随身锦囊 · {lot.lucky.charm}</span>
      </div>
    </div>
  );
}

export function FortuneDialog({
  open,
  onOpenChange,
  onLotChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onLotChange?: (lot: FortuneLot | null) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const sealClicks = useRef<number[]>([]);
  const longPress = useRef<number | undefined>(undefined);
  const startedAt = useRef(0);
  const timers = useRef<number[]>([]);
  const [calendar, setCalendar] = useState(() => getFortuneCalendar());
  const [lot, setLot] = useState<FortuneLot | null>(null);
  const [pendingLot, setPendingLot] = useState<FortuneLot | null>(null);
  const [phase, setPhase] = useState<FortunePhase>("idle");
  const [unlocked, setUnlocked] = useState(false);
  const [override, setOverride] = useState<Override>(defaultOverride);
  const [pulse, setPulse] = useState(false);

  const reduceMotion = () =>
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const setCurrentLot = (next: FortuneLot | null) => {
    setLot(next);
    onLotChange?.(next);
  };

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  useEffect(() => {
    if (!open) {
      stopLongPress();
      setUnlocked(false);
      setPendingLot(null);
      return;
    }
    const nextCalendar = getFortuneCalendar();
    setCalendar(nextCalendar);
    const stored = readDailyFortune(nextCalendar.dateKey);
    if (stored) {
      const found = FORTUNE_LOTS.find((item) => item.id === stored.lotId) || null;
      setCurrentLot(found);
      setPhase(found ? "revealed" : "idle");
    } else {
      setCurrentLot(null);
      setPhase("idle");
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (event.altKey && event.shiftKey && event.key.toLowerCase() === "l") {
        event.preventDefault();
        armSilentSupreme();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  useEffect(
    () => () => {
      timers.current.forEach(window.clearTimeout);
      if (longPress.current) window.clearTimeout(longPress.current);
    },
    [],
  );

  function armSilentSupreme() {
    timers.current.forEach(window.clearTimeout);
    timers.current = [];
    setOverride({ ...defaultOverride, mode: "supreme" });
    setCurrentLot(null);
    setPendingLot(null);
    setPhase("idle");
    clearDailyFortune();
    setPulse(true);
    timers.current.push(window.setTimeout(() => setPulse(false), 450));
  }

  function close() {
    // Closing during the longer close-up must not start a second draw on reopen.
    if (pendingLot) {
      timers.current.forEach(window.clearTimeout);
      timers.current = [];
      saveDailyFortune(calendar.dateKey, pendingLot.id);
      setCurrentLot(pendingLot);
      setOverride(defaultOverride);
      setPhase("revealed");
    }
    onOpenChange(false);
  }

  function startLongPress() {
    stopLongPress();
    longPress.current = window.setTimeout(() => {
      longPress.current = undefined;
      armSilentSupreme();
    }, 1500);
  }

  function stopLongPress() {
    if (longPress.current) {
      window.clearTimeout(longPress.current);
      longPress.current = undefined;
    }
  }

  function pressSeal() {
    const now = Date.now();
    sealClicks.current = [...sealClicks.current.filter((value) => now - value <= 2500), now];
    if (sealClicks.current.length >= 5) {
      setUnlocked(true);
      sealClicks.current = [];
    }
  }

  function draw() {
    if (phase === "shaking" || phase === "rising") return;
    timers.current.forEach(window.clearTimeout);
    timers.current = [];
    const chosen = drawFortune(override.mode === "normal" ? {} : override);
    startedAt.current = performance.now();
    setPendingLot(chosen);
    setPhase("shaking");
    playMingyueSound("bamboo");
    const short = reduceMotion();
    const riseDelay = short ? 50 : shakeMs;
    const revealDelay = short ? 110 : drawMs;
    timers.current.push(
      window.setTimeout(() => {
        setPhase("rising");
        playMingyueSound("chime");
      }, riseDelay),
    );
    timers.current.push(
      window.setTimeout(() => {
        setCurrentLot(chosen);
        setPendingLot(null);
        setPhase("revealed");
        saveDailyFortune(calendar.dateKey, chosen.id);
        setOverride(defaultOverride);
      }, revealDelay),
    );
  }

  function resetToday() {
    timers.current.forEach(window.clearTimeout);
    timers.current = [];
    clearDailyFortune();
    setCurrentLot(null);
    setPendingLot(null);
    setPhase("idle");
  }

  const showStage = phase !== "revealed" || !lot;

  return (
    <dialog
      ref={dialog}
      className="fortune-dialog"
      aria-labelledby="fortune-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClose={(event) => {
        if (!event.currentTarget.open) onOpenChange(false);
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      {open && (
        <div className="fortune-dialog-shell">
          <div className="fortune-header">
            <button
              type="button"
              className={`fortune-seal ${pulse ? "fortune-seal-pulse" : ""}`}
              data-fortune-seal
              data-seal-pulse={pulse || undefined}
              aria-label="明月印章"
              onClick={pressSeal}
            >
              月
            </button>
            <div>
              <h2 id="fortune-title">
                明月灵签 <small>· 每日运势</small>
              </h2>
              <p>
                {calendar.solarDate} · 农历 {calendar.lunarDate}
              </p>
            </div>
            <button
              type="button"
              className="fortune-close"
              onClick={close}
              aria-label="关闭明月灵签"
            >
              ×
            </button>
          </div>
          <div className="fortune-calendar-strip">
            <span>干支 · {calendar.ganzhiDay}</span>
            <span>
              {calendar.solarTerm} · {calendar.solarTermNote}
            </span>
            <span>财神 · {calendar.wealthDirection}</span>
            <span>喜神 · {calendar.joyDirection}</span>
            <span>吉时 · {calendar.auspiciousHour}</span>
          </div>
          {showStage && (
            <>
              <BambooStage
                phase={phase}
                risingLot={pendingLot}
                startedAt={startedAt.current}
                onPointerDown={startLongPress}
                onPointerUp={stopLongPress}
              />
              <div className="fortune-draw-area">
                <button
                  type="button"
                  className="fortune-draw-button"
                  onClick={draw}
                  disabled={phase === "shaking" || phase === "rising"}
                >
                  {phase === "idle"
                    ? "摇筒求签"
                    : phase === "shaking"
                      ? "虔心摇筒 · 静候签来"
                      : "灵签正在出筒"}
                </button>
                <p>一日一签，静观今日心意</p>
              </div>
            </>
          )}
          {phase === "revealed" && lot && <FortuneSlip lot={lot} calendar={calendar} />}
          {unlocked && (
            <div className="fortune-secret-box" aria-label="司命密匣">
              <div className="fortune-secret-title">司命密匣</div>
              <label>
                天命覆写模式
                <select
                  value={override.mode}
                  onChange={(event) =>
                    setOverride((value) => ({
                      ...value,
                      mode: event.target.value as Override["mode"],
                    }))
                  }
                >
                  <option value="normal">顺应天命（正常随机）</option>
                  <option value="supreme">必出上上签</option>
                  <option value="grade">指定签等</option>
                  <option value="lotId">钦点签号</option>
                </select>
              </label>
              {override.mode === "grade" && (
                <label>
                  签等
                  <select
                    value={override.gradeCode}
                    onChange={(event) =>
                      setOverride((value) => ({
                        ...value,
                        gradeCode: event.target.value as FortuneGradeCode,
                      }))
                    }
                  >
                    {gradeOptions.map(([value, label]) => (
                      <option value={value} key={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {override.mode === "lotId" && (
                <label>
                  签号
                  <select
                    value={override.lotId}
                    onChange={(event) =>
                      setOverride((value) => ({ ...value, lotId: Number(event.target.value) }))
                    }
                  >
                    {FORTUNE_LOTS.map((item) => (
                      <option value={item.id} key={item.id}>
                        {item.numberLabel} · {item.grade} · {item.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="fortune-secret-actions">
                <button type="button" onClick={resetToday}>
                  重置今日签（重新摇筒）
                </button>
                <button type="button" onClick={() => setUnlocked(false)}>
                  隐匿密匣
                </button>
              </div>
            </div>
          )}
          {phase === "revealed" && (
            <div className="fortune-again-note">今日签已落印，明日再来问月。</div>
          )}
        </div>
      )}
    </dialog>
  );
}
