import { useLayoutEffect } from "react";

// The event panel owns its selection. Clear its heading when the choices disappear.
export function useEventHeading(setHeading: (heading?: string) => void, heading?: string) {
  useLayoutEffect(() => {
    if (!heading) return;
    setHeading(heading);
    return () => setHeading();
  }, [heading, setHeading]);
}
