import { useMemo } from 'react';
import { Chip } from './Scoreboard.jsx';

const surname = (n) => n.split(' ').slice(-1)[0];

export function SummaryCard({ s }) {
  const highlights = Array.isArray(s.highlights) ? s.highlights : [];
  return (
    <article className="summary-card" aria-label={`Innings ${s.innings} summary`}>
      <h4>
        {s.team ? `${s.team} · ` : ''}Innings {s.innings} summary {s.source === 'ai' && <span className="ai-tag">AI</span>}
      </h4>
      <p style={{ margin: 0 }}>{s.summary}</p>
      {highlights.length > 0 && (
        <ul>
          {highlights.map((h, i) => (
            <li key={i}>{h}</li>
          ))}
        </ul>
      )}
    </article>
  );
}

export function Feed({ balls, summaries, game, status }) {
  // Newest first, with an "end of over" card after each completed over.
  const items = useMemo(() => {
    const out = [];
    for (let i = balls.length - 1; i >= 0 && out.length < 160; i--) {
      const b = balls[i];
      if (b.overEnd) out.push({ kind: 'over', b });
      out.push({ kind: 'ball', b });
    }
    return out;
  }, [balls]);

  const gameSummaries = summaries.filter((s) => s.game === game);
  const newestSeq = balls[balls.length - 1]?.seq;

  if (!balls.length) {
    return (
      <div className="empty">
        <div className="big" aria-hidden="true">🏏</div>
        Players are walking out. The first ball is seconds away.
      </div>
    );
  }

  return (
    <div>
      {gameSummaries.map((s) => (
        <SummaryCard key={`${s.game}-${s.innings}`} s={s} />
      ))}
      <ol className="feed" aria-label="Ball by ball commentary, newest first">
        {items.map((it) =>
          it.kind === 'over' ? (
            <li key={`o${it.b.seq}`} className="over-sep">
              <span>
                End of over <b>{it.b.over + 1}</b> · {it.b.score.team} <b className="num">{it.b.score.runs}/{it.b.score.wickets}</b>
              </span>
              <span className="num">
                <b>{it.b.overEnd.runs}</b> runs ({it.b.overEnd.bucket})
              </span>
            </li>
          ) : (
            <li key={it.b.seq} className={`feed-item ${it.b.seq === newestSeq ? 'new' : ''}`}>
              <span className="ov">
                {it.b.over}.{it.b.ball}
              </span>
              <Chip label={it.b.label} />
              <div className="txt">
                <div>
                  {it.b.commentary}
                  {it.b.commentarySource === 'ai' && (
                    <span className="ai-tag" title="AI commentary, generated only from this ball's data">
                      AI
                    </span>
                  )}
                </div>
                <div className="who">
                  {surname(it.b.bowler)} to {surname(it.b.batter)}
                  {it.b.result ? ` · ${it.b.result}` : ''}
                </div>
              </div>
            </li>
          ),
        )}
      </ol>
      {status === 'complete' && <p className="muted">Game over. A new game starts with the next ball.</p>}
    </div>
  );
}
