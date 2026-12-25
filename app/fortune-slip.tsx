import type { FortuneCalendar, FortuneLot } from "./mingyue-fortune-data";
import "./fortune-slip.css";

function PoemSheet({ lot }: { lot: FortuneLot }) {
  return (
    <section className="fortune-paper fortune-poem-sheet" aria-label="签诗">
      <div className="fortune-poem-frame">
        <div className="fortune-slip-ribbon">明月灵签 · {lot.numberLabel}</div>
        <div className="fortune-verse">
          <div className="fortune-slip-heading">
            <h2>{lot.title}</h2>
            <span className="fortune-grade">{lot.grade}</span>
          </div>
          <div className="fortune-poem">
            {lot.poem.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        </div>
        <div className="fortune-hexagram">{lot.hexagram}</div>
        <div className="fortune-element">{lot.element}</div>
      </div>
    </section>
  );
}

function ReadingSheet({ lot, calendar }: { lot: FortuneLot; calendar: FortuneCalendar }) {
  return (
    <section className="fortune-paper fortune-reading" aria-label="解签笺">
      <div className="fortune-reading-head">
        <h3>签解</h3>
        <span>
          {calendar.solarTerm} · {calendar.solarTermNote}　{calendar.ganzhiDay}
        </span>
      </div>
      <p>{lot.interpretation}</p>
      <p className="fortune-allusion">{lot.allusion}</p>
      <h3>经商心法</h3>
      <p>{lot.commerceNote}</p>
      <div className="fortune-yi-ji">
        <div>
          <strong>今日宜</strong>
          <div>
            {lot.yi.map((item) => (
              <span key={item}>{item}</span>
            ))}
          </div>
        </div>
        <div>
          <strong>今日忌</strong>
          <div>
            {lot.ji.map((item) => (
              <span key={item}>{item}</span>
            ))}
          </div>
        </div>
      </div>
      <div className="fortune-dimensions">
        {Object.values(lot.dimensions).map((item) => (
          <div key={item.label}>
            <div className="fortune-dimension-label">
              <strong>{item.label}</strong>
              <span className="fortune-stars" role="img" aria-label={`${item.score}星`}>
                {"★".repeat(item.score)}
                <span>{"☆".repeat(5 - item.score)}</span>
              </span>
            </div>
            <small>{item.comment}</small>
          </div>
        ))}
      </div>
      <div className="fortune-lucky">
        <span>
          <i style={{ backgroundColor: lot.lucky.colorHex }} />
          开运色 · {lot.lucky.colorName}
        </span>
        <span>吉时 · {lot.lucky.hour}</span>
        <span>财神吉位 · {calendar.wealthDirection}</span>
        <span>喜神吉位 · {calendar.joyDirection}</span>
        <span>随身锦囊 · {lot.lucky.charm}</span>
      </div>
    </section>
  );
}

export function FortuneSlip({
  lot,
  calendar,
  fresh,
}: {
  lot: FortuneLot;
  calendar: FortuneCalendar;
  fresh: boolean;
}) {
  return (
    <div className="fortune-slip" data-fortune-slip data-fresh={fresh || undefined}>
      <PoemSheet lot={lot} />
      <ReadingSheet lot={lot} calendar={calendar} />
    </div>
  );
}
