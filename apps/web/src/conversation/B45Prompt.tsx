import { useState } from "react";
import { b45Options } from "./b45-trial.js";
import type { B45Request } from "../../../../src/conversation/b45.js";
import "./b45.css";

const questions: Record<string, string> = {
  "ask:north": "富山駅の北口は、西・中央・東のどこを見ますか？",
  "ask:age": "どの年代の通過数を見ますか？",
  "ask:partner": "いまの地点と、どこを比べますか？",
  "ask:place": "どの観測地点を見ますか？",
  none: "操作を特定できませんでした。場所や比べたい条件をもう少し具体的に教えてください。",
};

export function b45Prompt(id: string) { return questions[id]; }

interface Props {
  id: string;
  input: B45Request;
  onChoose: (value: string) => void;
  onCancel: () => void;
}

export function B45Prompt({ id, input, onChoose, onCancel }: Props) {
  const choices = b45Options(id, input);
  const [selected, setSelected] = useState("");
  if (!choices.length) return null;
  const label = b45Prompt(id);
  return <div className="b45-prompt" data-ask={id} role="group" aria-label={label}>
    {choices.length > 10 ? <form onSubmit={event => {
      event.preventDefault();
      if (choices.some(c => c.id === selected)) onChoose(selected);
    }}>
      <select aria-label={label} value={selected} onChange={event => setSelected(event.target.value)} required>
        <option value="" disabled>地点を選択</option>
        {choices.map(c => <option key={c.id} value={c.id}>{c.description}</option>)}
      </select>
      <button type="submit" className="lp-apply" disabled={!selected}>決定</button>
    </form> : <div className="b45-options">
      {choices.map(c => <button type="button" key={c.id} data-choice={c.id}
        onClick={() => onChoose(c.id)}>{c.description}</button>)}
    </div>}
    <div className="b45-actions">
      <small>選択すると地図に反映します</small>
      <button type="button" onClick={onCancel}>取り消す</button>
    </div>
  </div>;
}
