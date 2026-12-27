import { useEffect, useRef, useState } from 'react';
import { useMatch } from './lib/useMatch.js';
import { session } from './lib/api.js';
import { enableWicketAlerts, localWicketNotification, notificationsSupported } from './lib/push.js';
import { Scoreboard, Manhattan } from './components/Scoreboard.jsx';
import { WinWorm } from './components/WinWorm.jsx';
import { Feed } from './components/Feed.jsx';
import { Scorecard } from './components/Scorecard.jsx';
import { Predict } from './components/Predict.jsx';
import { Chat } from './components/Chat.jsx';
import { Ask } from './components/Ask.jsx';
import { AuthDialog } from './components/AuthDialog.jsx';
import { Admin } from './components/Admin.jsx';
import { SystemPanel } from './components/SystemPanel.jsx';
import { ErrorBoundary } from './components/ErrorBoundary.jsx';

const TABS = [
  { id: 'live', label: 'Live', ico: '📡' },
  { id: 'card', label: 'Scorecard', ico: '📋' },
  { id: 'predict', label: 'Predict', ico: '🎯' },
  { id: 'chat', label: 'Chat', ico: '💬' },
  { id: 'ask', label: 'Ask', ico: '✨' },
  { id: 'more', label: 'More', ico: '⚙️' },
];

const CONN = {
  connecting: ['Connecting', 'warn'],
  live: ['Live', 'live'],
  reconnecting: ['Reconnecting', 'warn'],
  offline: ['Offline', 'bad'],
};

export default function App() {
  const { store, conn } = useMatch('demo');
  const [user, setUser] = useState(session.user);
  const [tab, setTab] = useState('live');
  const [authOpen, setAuthOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [toasts, setToasts] = useState([]);
  const [announcement, setAnnouncement] = useState('');
  const [flash, setFlash] = useState(null);
  const [overEvent, setOverEvent] = useState(null);
  const [unread, setUnread] = useState(0);
  const [online, setOnline] = useState(navigator.onLine);
  const seenEvent = useRef(0);
  const seenChat = useRef(0);
  const tabRefs = useRef({});

  const notify = (text, kind = '') => {
    const id = Math.random();
    setToasts((t) => [...t.slice(-2), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  };

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  // Turn store events into flashes, toasts and screen-reader announcements.
  useEffect(() => {
    for (const e of store.events) {
      if (e.id <= seenEvent.current) continue;
      seenEvent.current = e.id;
      if (e.kind === 'wicket' || e.kind === 'six' || e.kind === 'four') {
        setFlash({ id: e.id, kind: e.kind });
        const b = e.ball;
        setAnnouncement(
          e.kind === 'wicket'
            ? `Wicket! ${b.wicket.playerOut} is out. ${b.score.team} ${b.score.runs} for ${b.score.wickets}.`
            : `${e.kind === 'six' ? 'Six' : 'Four'} by ${b.batter}. ${b.score.team} ${b.score.runs} for ${b.score.wickets}.`,
        );
        if (e.kind === 'wicket') localWicketNotification(b).catch(() => {});
      } else if (e.kind === 'replay') {
        notify(`Back online. Replayed ${e.count} ball${e.count === 1 ? '' : 's'} you missed (#${e.from + 1} to #${e.to}), in order.`, 'good');
      } else if (e.kind === 'result') {
        notify(`🏆 ${e.text}`, 'good');
        setAnnouncement(`Game over. ${e.text}`);
      } else if (e.kind === 'summary') {
        notify(`Innings ${e.summary.innings} summary is in. See the Live tab.`);
      } else if (e.kind === 'over') {
        setOverEvent(e);
      }
    }
  }, [store.events]);

  useEffect(() => {
    const n = store.chat.length;
    if (tab === 'chat') setUnread(0);
    else if (seenChat.current && n > seenChat.current) setUnread((u) => Math.min(99, u + (n - seenChat.current)));
    seenChat.current = n;
  }, [store.chat, tab]);

  const tabs = TABS;
  const panelRef = useRef(null);

  function openTab(id) {
    setTab(id);
    // On phones the panel sits below the scoreboard: bring it into view.
    if (window.innerWidth < 960) requestAnimationFrame(() => panelRef.current?.scrollIntoView({ block: 'start' }));
  }

  function onTabKey(e, i) {
    const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!dir) return;
    const next = tabs[(i + dir + tabs.length) % tabs.length].id;
    openTab(next);
    tabRefs.current[next]?.focus();
  }

  function logout() {
    session.clear();
    setUser(null);
    setMenuOpen(false);
    notify('Logged out');
  }

  async function alerts() {
    setMenuOpen(false);
    try {
      const mode = await enableWicketAlerts();
      notify(mode === 'push' ? 'Wicket alerts on, even when the app is closed.' : 'Wicket alerts on while this tab is open.', 'good');
    } catch (e) {
      notify(e.message, 'bad');
    }
  }

  const [connLabel, connClass] = CONN[store.conn] ?? CONN.connecting;

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to match
      </a>
      <div className="app">
        <header className="topbar">
          <div className="brand">
            <img className="brand-mark" src="/icon.svg" alt="" />
            <span>
              krik<b>buzz</b> live
            </span>
          </div>
          <div className="spacer" />
          {store.watching != null && (
            <span className="pill num" title="Fans watching right now">
              👥 {store.watching.toLocaleString('en-IN')}
            </span>
          )}
          <span className={`pill ${connClass}`} role="status" aria-label={`Connection: ${connLabel}`}>
            <span className="dot" aria-hidden="true" />
            {connLabel}
          </span>
          {user ? (
            <button className="btn small" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((m) => !m)}>
              {user.name.split(' ')[0]}
              {user.role === 'admin' ? ' · admin' : ''}
            </button>
          ) : (
            <button className="btn small primary" onClick={() => setAuthOpen(true)}>
              Log in
            </button>
          )}
          {menuOpen && user && (
            <div className="menu" role="menu">
              <div className="who">
                Signed in as <b>{user.email}</b> ({user.role})
              </div>
              {notificationsSupported() && (
                <button role="menuitem" onClick={alerts}>
                  🔔 Wicket alerts
                </button>
              )}
              <button role="menuitem" onClick={() => { openTab('more'); setMenuOpen(false); }}>
                ⚙️ Under the hood
              </button>
              <button role="menuitem" onClick={logout}>
                Log out
              </button>
            </div>
          )}
        </header>

        {(!online || store.fromCache) && (
          <div className="notice warn offline-bar" role="status">
            You're offline. This is the last scorecard we saw; it will catch up ball by ball when you reconnect.
          </div>
        )}

        <main id="main">
          {store.status === 'loading' && (
            <div className="grid">
              <div className="skeleton" style={{ height: 300 }} aria-label="Loading match" />
              <div className="skeleton" style={{ height: 300 }} />
            </div>
          )}
          {store.status === 'error' && (
            <div className="card">
              <div className="empty">
                <div className="big" aria-hidden="true">📡</div>
                <p>Couldn't load the match: {store.error}</p>
                <button className="btn primary" onClick={() => location.reload()}>
                  Try again
                </button>
              </div>
            </div>
          )}
          {store.status === 'ready' && store.state && (
            <div className="grid">
              <div className="left">
                <Scoreboard state={store.state} lastBall={store.lastBall} flash={flash} lastResult={store.lastResult} />
                <WinWorm state={store.state} balls={store.balls} />
                <Manhattan state={store.state} />
              </div>
              <div className="right">
                <nav className="tabs bottom" role="tablist" aria-label="Match sections">
                  {tabs.map((t, i) => (
                    <button
                      key={t.id}
                      ref={(el) => (tabRefs.current[t.id] = el)}
                      role="tab"
                      id={`tab-${t.id}`}
                      className="tab"
                      aria-selected={tab === t.id}
                      aria-controls={`panel-${t.id}`}
                      tabIndex={tab === t.id ? 0 : -1}
                      onClick={() => openTab(t.id)}
                      onKeyDown={(e) => onTabKey(e, i)}
                    >
                      <span className="ico" aria-hidden="true">
                        {t.ico}
                      </span>
                      {t.label}
                      {t.id === 'chat' && unread > 0 && <span className="badge num">{unread}</span>}
                    </button>
                  ))}
                </nav>
                <div className="panel" ref={panelRef} role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
                  <ErrorBoundary key={tab}>
                  {tab === 'live' && (
                    <section className="card" aria-label="Ball by ball">
                      <h2>Ball by ball</h2>
                      <Feed balls={store.balls} summaries={store.summaries} game={store.state.game} status={store.state.status} />
                    </section>
                  )}
                  {tab === 'card' && (
                    <section className="card" aria-label="Scorecard">
                      <h2>Scorecard</h2>
                      <Scorecard state={store.state} />
                    </section>
                  )}
                  {tab === 'predict' && (
                    <Predict
                      state={store.state}
                      lastBall={store.lastBall}
                      user={user}
                      leaderboard={store.leaderboard}
                      overEvent={overEvent}
                      onLogin={() => setAuthOpen(true)}
                      notify={notify}
                    />
                  )}
                  {tab === 'chat' && <Chat messages={store.chat} user={user} onLogin={() => setAuthOpen(true)} />}
                  {tab === 'ask' && <Ask />}
                  {tab === 'more' && (
                    <>
                      {user?.role === 'admin' && <Admin notify={notify} />}
                      <SystemPanel conn={store.conn} latestSeq={store.latestSeq} onDrop={() => conn.current?.simulateDrop(8000)} />
                    </>
                  )}
                  </ErrorBoundary>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.text}
          </div>
        ))}
      </div>
      <div className="sr-only" aria-live="assertive">
        {announcement}
      </div>

      <AuthDialog
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onAuthed={(u) => {
          setUser(u);
          setAuthOpen(false);
          notify(`Welcome, ${u.name}!`, 'good');
        }}
      />
    </>
  );
}
