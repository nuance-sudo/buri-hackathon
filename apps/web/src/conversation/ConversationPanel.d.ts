import type { ReactElement, RefObject } from "react";
import type { Location } from "../../../../src/contracts/models.js";
import type { CameraView } from "../pulse/PulseMap.js";
import type { SharedSelection } from "./selection-state.js";
import type { Aggregate, DemoData } from "./snapshot.js";

export interface PanelActions {
  pick(id: string, opensPanel?: boolean): void;
  seek(hour: number): void;
  day(date: string, forecast?: boolean): void;
  escape(): boolean;
  cancelPending(): void;
}

export function ConversationPanel(
  props: {
    data: DemoData;
    open: boolean;
    committed: SharedSelection;
    bridge: RefObject<PanelActions | null>;
    camera(): CameraView | undefined;
    onOpen(): void;
    onClose(): void;
    move(plan: SharedSelection, frame?: Location[], view?: CameraView, aggregate?: Aggregate | null): void;
  },
): ReactElement;
