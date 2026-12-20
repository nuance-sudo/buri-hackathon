import type { ReactElement, RefObject } from "react";
import type { Location } from "../../../../src/contracts/models.js";
import type { CameraView } from "../pulse/PulseMap.js";
import type { Aggregate, DemoData, Selection } from "./snapshot.js";

export interface PanelActions {
  pick(id: string): void;
  seek(hour: number): void;
  day(date: string, forecast?: boolean): void;
  escape(): boolean;
}

export function ConversationPanel(
  props: Omit<Selection, "places"> & {
    data: DemoData;
    open: boolean;
    started: RefObject<boolean>;
    pair: Location[];
    bridge: RefObject<PanelActions | null>;
    camera(): CameraView | undefined;
    onShowMap?(): void;
    onClose(): void;
    move(plan: Selection, frame?: Location[], view?: CameraView, aggregate?: Aggregate | null): void;
  },
): ReactElement;
