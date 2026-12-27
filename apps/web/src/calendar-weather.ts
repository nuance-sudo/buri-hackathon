import { useMemo } from "react";
import type { AnalyticsResult, WeatherHour } from "../../../src/contracts/models.js";
import { useApi } from "./api/client.js";
import { cityWeather, usableReadings } from "./pulse/weather.js";

export function noonWeather(rows: readonly WeatherHour[], rain?: number | null) {
  const noon = usableReadings(rows.filter(row=>row.hourJst===12));
  const scene = cityWeather(noon,"observed");
  const temp = noon.find(row=>row.metricKey==="air_temperature_c")?.value;
  if (scene.source==="なし" && temp==null) {
    if (rain==null || rain<0 || !Number.isFinite(rain)) return;
    return { icon:rain>0?"予☂":"予0", title:"12時の降水予報 "+rain+" mm" };
  }
  const icon = {sun:"☀",cloud:"☁",rain:"☂",snow:"❄",sleet:"❄",fog:"霧",precipitation:"☂",neutral:"−"}[scene.effect];
  return {icon, title:"12時の観測 "+(scene.source==="なし"?"":scene.label)+(temp==null?"":" "+temp+"℃")};
}

export function useCalendarWeather(month:string, version?:string) {
  const snapshot = useMemo(()=>({version}),[version]);
  const [year,m] = month.split("-").map(Number);
  const dateTo = new Date(Date.UTC(year,m,0)).toISOString().slice(0,10);
  const result = useApi<AnalyticsResult<WeatherHour>>("weather-hourly",{dateFrom:month+"-01",dateTo},true,snapshot);
  return useMemo(()=>{
    const days = new Map<string,WeatherHour[]>();
    for (const row of result?.result?.items ?? []) {
      if (row.hourJst!==12) continue;
      const list = days.get(row.observedDateJst) ?? [];
      list.push(row);
      days.set(row.observedDateJst,list);
    }
    return { days, error: result?.error };
  },[result]);
}
