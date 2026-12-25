import "./b3.css";

interface Props {
  choices: { id: string; description: string }[];
  id: string;
  onApply: () => void;
  onCancel: () => void;
}

export function B3Preview({ choices, id, onApply, onCancel }: Props) {
  // The experiment calls camera 04 富山駅北口. Distinguish it from west and east on the map.
  const label = (text: string) => text.replaceAll("富山駅北口", "富山駅北口（中央）");
  const selected = choices.find(choice => choice.id === id);
  const canApply = selected && id !== "none";
  return (
    <section className="b3-preview" aria-label="B-3 · Decisions">
      <strong>B-3 · Decisions</strong>
      <p role="status">{canApply ? label(selected.description)
        : "操作を特定できませんでした。比べたい地点や日時を指定してください。"}</p>
      <div className="b3-actions">
        <button type="button" onClick={onCancel}>{canApply ? "取り消し" : "閉じる"}</button>
        {canApply && <button className="lp-apply" type="button" onClick={onApply}>地図に反映</button>}
      </div>
      <details>
        <summary>全候補を見る（{choices.length}件）</summary>
        <ol type="A">
          {choices.map(choice => <li key={choice.id} aria-current={choice.id === id}>
            {label(choice.description)}{choice.id === id && "（選択）"}
          </li>)}
        </ol>
      </details>
    </section>
  );
}
