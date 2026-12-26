// Deterministic fixtures, never reported as model accuracy.
export function mock(code) {
  const field=k=>code.includes(k.toUpperCase())?"ask":code.includes(k)?"show":"hide";
  return {card:({s:"single",p:"peak",c:"compare",r:"rank",x:"none",n:"none"})[code[0]],
    readiness:code==="x"?"unsupported":/[A-Z]|^n/.test(code)?"select":"ready",
    showLocation:field("l"),showCalendar:field("d"),showAge:field("a"),showTime:field("t"),
    showGender:field("g"),multiDay:code.includes("m")?"yes":"no"};
}
