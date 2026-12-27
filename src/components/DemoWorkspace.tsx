import React, { useRef, useState } from 'react';
import { FormattedMessage } from './FormattedMessage';
import '../styles/ChatInterface.css';
import '../styles/ChatWorkspace.css';
import '../styles/Transcript.css';
import '../styles/CompactComposer.css';
import '../styles/DemoWorkspace.css';

// Public by design. Do not import auth, the router, or private history here.
const samples = [
  { title: 'Build an app', mode: 'Chat', question: 'Build a Python cash-flow check that catches a shortfall before payday.',
    reply: 'Check the **lowest running balance**, even if the ending balance is positive. Keep all amounts in cents.\n\n```python\ndef low_point(opening, changes):\n    lowest = balance = opening\n    for change in changes:\n        balance += change\n        lowest = min(lowest, balance)\n    return lowest\n\nassert low_point(10000, [-12000, 20000]) == -2000\n```\n\nThe account dips to **−$20** before recovering to $180.' },
  { title: 'Analyze a file', mode: 'Chat', question: 'Analyze sample.csv — opening $100, rent −$120, payday +$200.',
    reply: '**Closing balance** $180\n\n**Lowest balance** −$20, just after rent.\n\nMove payday ahead of rent and the low point becomes $100. The closing balance stays the same.' },
  { title: 'Compare ideas', mode: 'Compare', question: 'Should a team of two ship a monolith or microservices?',
    reply: '**A · Modular monolith**\n\nStart with a single deployable. Give billing a clear interface and test it separately.\n\n**B · Microservices**\n\nSplit billing when it needs independent scaling or releases. Allow for retries, tracing and failure recovery.' },
  { title: 'Debate a topic', mode: 'Debate', question: 'Should an AI router always choose the fastest model?',
    reply: '**Proposal**\n\nUse the fastest model for short, reversible tasks like formatting a list.\n\n**Challenge**\n\nA cheap error in a migration plan can cost hours.\n\n**Synthesis**\n\nRoute by risk and complexity first, then optimize latency within that group.' },
] as const;
type Mode = typeof samples[number]['mode'];
type Turn = { question: string; reply: string; label: string };
const modes: Mode[] = ['Chat', 'Compare', 'Debate'];
const icons = [
  <svg key="0" viewBox='0 0 24 24'><path d='M4 5.5h16v12H9l-5 3v-15Z' /></svg>,
  <svg key="1" viewBox='0 0 24 24'><path d='M12 3v17M5 6h14M5 6l-3 7h6L5 6Zm14 0-3 7h6l-3-7ZM8 20h8' /></svg>,
  <svg key="2" viewBox='0 0 24 24'><path d='M3 5.5A2.5 2.5 0 0 1 5.5 3h8A2.5 2.5 0 0 1 16 5.5v5a2.5 2.5 0 0 1-2.5 2.5H8l-4 3v-4.3A2.5 2.5 0 0 1 3 9.5v-4Z' /><path d='M8 16.5A2.5 2.5 0 0 0 10.5 19H16l4 3v-4.3a2.5 2.5 0 0 0 1-2.2v-4A2.5 2.5 0 0 0 18.5 9H18' /></svg>,
  <svg key="3" viewBox='0 0 24 24'><path d='m8 5-6 7 6 7M16 5l6 7-6 7' /></svg>,
  <svg key="4" viewBox='0 0 24 24'><path d='M6 2h9l5 5v15H6zM15 2v6h5M9 13h8M9 17h8' /></svg>,
  <svg key="5" viewBox='0 0 24 24'><path d='M12 3v17M5 6h14M5 6l-3 7h6L5 6Zm14 0-3 7h6l-3-7ZM8 20h8' /></svg>,
  <svg key="6" viewBox='0 0 24 24'><path d='M3 5.5A2.5 2.5 0 0 1 5.5 3h8A2.5 2.5 0 0 1 16 5.5v5a2.5 2.5 0 0 1-2.5 2.5H8l-4 3v-4.3A2.5 2.5 0 0 1 3 9.5v-4ZM8 16.5A2.5 2.5 0 0 0 10.5 19H16l4 3v-4.3a2.5 2.5 0 0 0 1-2.2v-4A2.5 2.5 0 0 0 18.5 9H18' /></svg>
];

function ScriptedCompare({ reply }: { reply: string }) {
  const [active, setActive] = useState(0);
  const [preferred, setPreferred] = useState<number>();
  const answers = reply.split(/\n\n(?=\*\*B ·)/);
  return <div className="comparison-results-container">
    <div className="comparison-switch" role="group" aria-label="View comparison response">
      {['A', 'B'].map((side,i) => <button key={side} className="comparison-action" aria-pressed={active === i} onClick={() => setActive(i)}>Model {side}</button>)}
    </div>
    {answers.map((answer,i) => <div key={i} className={'comparison-column model-' + (i ? 'b' : 'a') + (preferred === i ? ' is-preferred' : '')} data-selected={active === i}>
      <div className="comparison-header"><span className="comparison-model-badge">{i ? 'Deep' : 'Fast'}</span><span className="comparison-cost">$0.00</span></div>
      <div className="comparison-content"><FormattedMessage content={answer} /></div>
      <div className="comparison-footer">
        <button className="comparison-action" aria-pressed={preferred === i} onClick={() => setPreferred(i)}>{preferred === i ? 'Preferred' : 'Prefer this'}</button>
      </div>
    </div>)}
  </div>;
}

export default function DemoWorkspace({ site = '', mark = '/prismatix-arctic-mark.svg' }: { site?: string; mark?: string }) {
  const [mode, setMode] = useState<Mode>('Chat');
  const [draft, setDraft] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [model, setModel] = useState('Auto Router');
  const [panel, setPanel] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  React.useEffect(() => { if (turns.length) end.current?.scrollIntoView({block:'nearest'}); }, [turns]);
  const toggle = (name: string) => setPanel(panel === name ? '' : name);
  function choose(item: typeof samples[number]) {
    setMode(item.mode);
    setDraft(item.question);
    setPanel('');
    input.current?.focus();
  }
  function reset() {
    setDraft('');
    setTurns([]);
    setMode('Chat');
    setPanel('');
    setModel('Auto Router');
    input.current?.focus();
  }
  function send() {
    const question = draft.trim();
    if (!question) return;
    const sample = samples.find(s => s.question === question);
    const reply = sample && sample.mode === 'Chat' && model === 'Fast' ? sample.reply.split('\n\n')[0] || sample.reply
      : sample && sample.mode === 'Chat' && model === 'Deep' ? sample.reply + '\n\n**Check the boundary**\n\nRepeat with payday three days later and verify the minimum for each date.'
      : sample?.reply ?? 'This is a scripted preview. Choose **＋** for a prepared question, or open the live app for a personalized response.';
    const label = sample && sample.mode !== 'Chat' ? sample.mode : mode === 'Chat' ? model : mode;
    setTurns(previous => [...previous, { question, reply, label }]);
    setPanel('');
    setDraft('');
    input.current?.focus();
  }
  const menu = samples.map(s => <button key={s.title} onClick={() => choose(s)}>{s.title}</button>);
  return <div className={'app-with-sidebar arctic-workbench arctic-new-chat px-shell scripted-workspace' + (turns.length ? ' arctic-has-history' : '')}
    onKeyDown={e => { if (e.key === 'Escape') { setPanel(''); input.current?.focus(); } }}>
    <header className="chat-header"><div className="header-content">
      <div className="header-left">
        <button className="px-new" aria-label="Demo conversations" aria-expanded={panel === 'samples'} onClick={() => toggle('samples')}>☰</button>
        <button className="px-new" aria-label="New chat" onClick={reset}><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <path d="M14 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-9M10 14l1-4 8-8 3 3-8 8z"/>
              </svg></button>
        <span className="px-title">Prismatix</span>
        <small className="demo-tag" title="No live requests">Scripted demo</small>
        <a className="demo-open" href={site + '/'}>Open live app</a>
      </div>
      <div className="header-actions">
        <button className="px-new" aria-label="Routing details" onClick={() => toggle('route')}><svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="2"><path d="M3 6h18M3 12h18M3 18h18M8 3v6m8 0v6m-9 0v6"/></svg></button>
        <button className="spend-pill" onClick={() => toggle('cost')}><span className="spend-pill-value">$0.00</span><span className="spend-pill-label">Today</span></button>
        <button className="user-button" aria-label="Account menu" onClick={() => toggle('account')}><span className="user-avatar">D</span></button>
      </div>
    </div></header>
    {panel && <aside className="demo-panel" aria-label="Demo options">
      <button onClick={() => setPanel('')} aria-label="Close options">×</button>
      {panel === 'samples' && menu}
      {panel === 'route' && <p>{mode} · {model}. This preview uses scripted answers. No model receives your message.</p>}
      {panel === 'cost' && <p>Demo spend is $0.00. No tokens are billed.</p>}
      {panel === 'voice' && <p>Voice input is available in the live app. This demo never accesses your microphone.</p>}
      {panel === 'account' && <strong>Demo account</strong>}
      <a href={site + '/about'}>About Prismatix</a><a href={site + '/'}>Open live app</a>
    </aside>}
    <main className={'chat-container' + (turns.length ? '' : ' is-empty')}>
      <section className="chat-messages" aria-label="Conversation">
        {!turns.length ? <div className="empty-state">
          <div className="arctic-mode-switch" role="group" aria-label="Chat workflow">
            {modes.map((m,i) => <button key={m} className={'arctic-mode-button' + (mode === m ? ' active' : '')} aria-pressed={mode === m}
              onClick={() => choose(i === 0 ? samples[0] : i === 1 ? samples[2] : samples[3])}>
              <span className="arctic-mode-icon" aria-hidden="true">{icons[i]}</span>{m}</button>)}
          </div>
          <img className="arctic-hero-mark" src={mark} alt="" />
          <h2 className="empty-state-hero-title">What can I help you with?</h2>
          <p>Choose a model or let Prismatix pick one for you.</p>
          <div className="empty-state-capabilities">{samples.map((s,i) => <button key={s.title} className="capability-card" onClick={() => choose(s)}>
            <span className="capability-card-header"><span className="capability-card-icon" aria-hidden="true">{icons[i+3]}</span><span className="capability-card-title">{s.title}</span></span>
          </button>)}</div>
        </div> : <div className="messages-list" aria-live="polite">{turns.map((turn,i) => <React.Fragment key={i}>
          <div className="message message-user"><div className="message-avatar">U</div><div className="message-content"><div className="message-header"><span className="message-role">You</span></div><div className="message-text">{turn.question}</div></div></div>
          <div className="message message-assistant"><div className="message-avatar">△</div><div className="message-content"><div className="message-header"><span className="message-role">Assistant</span><span className="message-model-pill">{turn.label} · Scripted</span></div>{turn.reply === samples[2].reply ? <ScriptedCompare reply={turn.reply} /> : <FormattedMessage content={turn.reply} />}</div></div>
        </React.Fragment>)}<div ref={end} /></div>}
      </section>
      <div className="chat-input-container compact-composer"><div className="input-wrapper">
        <div className="input-row glass-surface">
          <div className="composer-primary-row"><textarea ref={input} className="chat-input" rows={1} aria-label="Message Prismatix" maxLength={2000} placeholder="Ask anything…" value={draft}
            onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} /></div>
          <div className="composer-tool-row"><button className="composer-tool-btn" aria-label="Add sample" onClick={() => toggle('samples')}>＋</button></div>
          <div className="composer-model-bar"><select aria-label="Demo model" value={model} onChange={e => setModel(e.target.value)}><option value="Auto Router">✨ Auto Router</option><option>Fast</option><option>Deep</option></select></div>
          <button className="composer-tool-btn voice-dictation-btn" aria-label="Voice dictation" onClick={() => toggle('voice')}><svg width='18' height='18' viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='2' strokeLinecap='round' strokeLinejoin='round' aria-hidden='true'>
                <path d='M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z' />
                <path d='M19 10v2a7 7 0 0 1-14 0v-2' />
                <line x1='12' y1='19' x2='12' y2='23' />
                <line x1='8' y1='23' x2='16' y2='23' />
              </svg></button>
          <button className="send-button" aria-label="Send message" onClick={send} disabled={!draft.trim()}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 2 11 13M22 2 15 22 11 13 2 9Z"/></svg></button>
        </div>
      </div></div>
    </main>
  </div>;
}
