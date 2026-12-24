// The visible "what is Genie doing" trace: every tool call, with its result.
export default function ToolTrace({ tools }) {
  if (!tools.length) return null;
  return (
    <ul className="trace" aria-label="Genie's steps">
      {tools.map((t, i) => (
        <li key={i} className={t.ok === null ? 'run' : t.ok ? 'ok' : 'bad'}>
          <details>
            <summary>
              <span className="icon">{t.ok === null ? '…' : t.ok ? '✓' : '✗'}</span>
              <code>{t.name}</code>
              {t.summary && <span className="sum"> {t.summary}</span>}
            </summary>
            <pre>{JSON.stringify(t.args ?? {}, null, 2)}</pre>
          </details>
        </li>
      ))}
    </ul>
  );
}
