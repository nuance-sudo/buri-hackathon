import "./b3.css";

interface Props {
  choices: { id: string; description: string }[];
  id: string;
  variant?: "B-4" | "B-5";
}

export function B3Choices({ choices, id, variant }: Props) {
  // Camera 04 is the central north exit. Keep the experiment's label on the wire.
  return (
    <details className={variant ? "b3-choices b45-details" : "b3-choices"}>
      <summary>{variant ?? "B-3"} · Decisions の選択（候補{choices.length}件）</summary>
      <ol type="A">
        {choices.map(choice => (
          <li key={choice.id} aria-current={choice.id === id}>
            {variant ? choice.description : choice.description.replaceAll("富山駅北口", "富山駅北口（中央）")}
            {choice.id === id && "（選択）"}
          </li>
        ))}
      </ol>
    </details>
  );
}
