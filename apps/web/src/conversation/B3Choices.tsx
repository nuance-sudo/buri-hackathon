import "./b3.css";

interface Props {
  choices: { id: string; description: string }[];
  id: string;
}

export function B3Choices({ choices, id }: Props) {
  // Camera 04 is the central north exit. Keep the experiment's label on the wire.
  return (
    <details className="b3-choices">
      <summary>B-3 · Decisions の選択（候補{choices.length}件）</summary>
      <ol type="A">
        {choices.map(choice => (
          <li key={choice.id} aria-current={choice.id === id}>
            {choice.description.replaceAll("富山駅北口", "富山駅北口（中央）")}
            {choice.id === id && "（選択）"}
          </li>
        ))}
      </ol>
    </details>
  );
}
