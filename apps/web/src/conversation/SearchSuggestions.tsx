import type { SearchSuggestion } from "./search-assist.js";

type Props = {
  results: SearchSuggestion[];
  busy?: boolean;
  notice?: string;
  noMatch?: boolean;
  onSelect(item: SearchSuggestion): void;
};

export function SearchSuggestions({ results, busy, notice, noMatch, onSelect }: Props) {
  if (!notice && !results.length && !noMatch) return null;
  return (
    <div className="as-events" role="region" aria-label="検索候補">
      {notice && <p className="as-warn" role="status">{notice}</p>}
      {results.length > 0 ? (
        <>
          <p className="as-label">
            該当する催し・地点候補（{results.length}件） · 選んで詳細や人通りを確認できます
          </p>
          {results.map(item => (
            <button
              key={item.id}
              type="button"
              disabled={busy}
              style={{
                display: "grid",
                gap: "2px",
                textAlign: "left",
                width: "100%",
                overflowWrap: "anywhere",
              }}
              onClick={() => onSelect(item)}
            >
              <strong>{item.title}</strong>
              <span>{item.subtitle}</span>
              {item.meta && <small>{item.meta}</small>}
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
