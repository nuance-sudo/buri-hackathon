import { useRef, type KeyboardEvent } from "react";
import type { SearchSuggestion } from "./search-assist.js";

type Props = {
  results: SearchSuggestion[];
  busy?: boolean;
  notice?: string;
  noMatch?: boolean;
  onSelect(item: SearchSuggestion): void;
};

export function SearchSuggestions({ results, busy, notice, noMatch, onSelect }: Props) {
  const regionRef = useRef<HTMLDivElement>(null);

  if (!notice && !results.length && !noMatch) return null;

  function onButtonKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    const buttons = Array.from(
      regionRef.current?.querySelectorAll<HTMLButtonElement>("button.as-choice:not(:disabled)") ?? [],
    );
    const current = buttons.indexOf(e.currentTarget);
    if (current < 0 || buttons.length < 2) return;
    e.preventDefault();
    const next =
      e.key === "ArrowDown"
        ? (current + 1) % buttons.length
        : e.key === "ArrowUp"
          ? (current - 1 + buttons.length) % buttons.length
          : e.key === "Home"
            ? 0
            : buttons.length - 1;
    buttons[next]?.focus();
  }

  return (
    <div ref={regionRef} className="as-events as-suggestions" role="region" aria-label="検索候補">
      {notice && <p className="as-warn" role="status">{notice}</p>}
      {results.length > 0 ? (
        <>
          <p className="as-label">
            候補（{results.length}件）から1つ選んでください
          </p>
          {results.map(item => (
            <button
              key={item.id}
              type="button"
              className="as-choice as-suggestion"
              disabled={busy}
              onKeyDown={onButtonKeyDown}
              onClick={() => onSelect(item)}
            >
              <span className="as-choice-body">
                <span className="as-choice-head">
                  <span className="as-kind" data-kind={item.kind} aria-hidden="true">
                    {item.kind === "event" ? "催し" : "地点"}
                  </span>
                  <strong>{item.title}</strong>
                </span>
                <span className="as-choice-sub">{item.subtitle}</span>
                {item.meta && <small className="as-choice-meta">{item.meta}</small>}
              </span>
              <span className="as-choice-go" aria-hidden="true">選ぶ ›</span>
            </button>
          ))}
        </>
      ) : (
        noMatch && (
          <p className="as-label" role="status">
            該当する催し・地点候補は見つかりませんでした。下の条件から手動で選べます。
          </p>
        )
      )}
    </div>
  );
}
