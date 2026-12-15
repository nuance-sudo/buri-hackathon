import assert from "node:assert/strict";
import {readFile, mkdir, writeFile} from "node:fs/promises";
import {gunzipSync} from "node:zlib";
const root = new URL("../../",import.meta.url);
const read = path => readFile(new URL(path,root));
const json = async path => JSON.parse(await read(path));
const base = "apps/map-lab/public/data/";
const raw = JSON.parse(gunzipSync(await read("data/map-lab/pulse.json.gz")));
const [w,s,e,n] = raw.bounds;
const bands = [["環水公園・駅北",36.703,n],["富山駅周辺",36.698,36.703],
  ["県庁・城址公園",36.6935,36.698],["総曲輪・中央通り",s,36.6935]];
const band = y => bands.find(([,low])=>y>=low)?.[0] ?? bands.at(-1)[0];
const fc = features => ({type:"FeatureCollection",features});
const camera = await json("data/reference/toyama_ai_camera_locations.json");
const sites = camera.cameras.map(({location_id:id, display_name:name,longitude:x,latitude:y})=>{
  assert.ok(Math.min((x-w)*89000,(e-x)*89000,(y-s)*110500,(n-y)*110500)>=250,id);
  return {type:"Feature",properties:{id,name,zone:band(y)},geometry:{type:"Point",coordinates:[x,y]}};
});
assert.equal(new Set(sites.map(f=>f.properties.id)).size,27);
const old = new Map();
for (const dir of ["district","town"]) {
  for (const f of (await json(base+dir+"/buildings.geojson")).features) old.set(f.id,f);
}
const prev = await json(base+"town/manifest.json");
const source = "osm-pulse-20261215";
const ids = new Set();
const features = raw.buildings.map(([kind,key,version,stamp,label,levels,height,coordinates])=>{
  const id = "osm-"+kind+"-"+key;
  assert.ok(!ids.has(id));
  ids.add(id);
  const url = "https://www.openstreetmap.org/"+kind+"/"+key;
  const geometry = {type:"Polygon",coordinates};
  const center = i => {
    const a=coordinates[0].map(p=>p[i]);
    return +((Math.min(...a)+Math.max(...a))/2).toFixed(7);
  };
  const longitude=center(0), latitude=center(1), zone=band(latitude);
  const prior=old.get(id);
  if (prior) {
    assert.deepEqual(geometry,prior.geometry);
    assert.equal(version,id==="osm-way-226331647"?4:prior.properties.footprint_source_version);
    return {...prior,properties:{...prior.properties,zone,footprint_source_id:source,footprint_source_version:version,footprint_element_updated_at:stamp}};
  }
  const h=height===null?null:Number(height), count=levels===null?null:Number(levels);
  assert.ok(h===null || (h>0 && h<300));
  assert.ok(count===null || (Number.isInteger(count) && count>0 && count<100));
  return {type:"Feature",id,geometry,properties:{
    building_id:id,name:label || zone+" · "+key,zone,longitude,latitude,
    data_classification:"real_building_pilot",source,source_feature_id:kind+"/"+key,
    footprint_source_id:source,footprint_source_version:version,footprint_source_url:url,
    footprint_element_updated_at:stamp,footprint_match_status:"OSMの輪郭",
    height_m:h,height_source_id:h?source:null,height_reference:h?"OSM height（測定方法未確認）":null,
    method:h?"open_dataset":"unknown",source_url:h?url:null,verification_status:h?"needs_review":"unconfirmed",
    num_floors:count,floors_method:count?"open_dataset":null,floors_source_id:count?source:null,
    floor_height_m:null,notes:"範囲は緯度で区分。現況未確認。"
  }};
});
for (const id of old.keys()) assert.ok(ids.has(id),id);
const stats = list => {
  const official=list.filter(f=>f.properties.method==="official_document").length;
  const osm=list.filter(f=>f.properties.method==="open_dataset").length;
  const floors=list.filter(({properties:p})=>p.height_m===null && p.num_floors && !p.estimate_blocked).length;
  return {total:list.length,official,osm,floors,fallback:list.length-official-osm-floors};
};
const metrics = stats(features);
assert.equal(metrics.total,6363);
assert.equal(metrics.official,7);
const byZone=bands.map(([zone])=>({zone,...stats(features.filter(f=>f.properties.zone===zone))}));
console.table(byZone);
console.log(metrics,old.size);
const manifest = {
  dataset_id:"pulse-27-20261215",title:"TOYAMA PULSE 観測27地点",
  description:"推定位置を含む南北の連続範囲。区分は緯度による。OSM高さは未検証。",
  data_classification:prev.data_classification,coordinate_reference_system:"EPSG:4326",
  bounds:raw.bounds,feature_count:features.length,accessed_at:"2026-12-15",
  metrics:{...metrics,byZone,retained:old.size},license:prev.license,license_url:prev.license_url,
  attribution:prev.attribution+" / "+camera.sourceAttribution.join(" / "),
  sources:[{id:source,title:"OpenStreetMap 建物・道路（4分割取得）",attribution:"© OpenStreetMap contributors",
    source_url:"https://www.openstreetmap.org/copyright",license_url:prev.license_url},
    {id:"pulse-sites",title:"人流27地点（推定位置）",source_url:camera.sources["city.html"].url,
     attribution:camera.sourceAttribution.join(" / ")},...prev.sources],
  acquisition:raw.parts,rendering:prev.rendering,sites:fc(sites),
  streets:fc(raw.roads.map(([id,kind,geometry])=>({type:"Feature",id,geometry,properties:{kind}}))),
  zones:fc(bands.map(([zone,a,b])=>({type:"Feature",properties:{zone},geometry:{
    type:"Polygon",coordinates:[[[w,a],[e,a],[e,b],[w,b],[w,a]]]}})))
};
const header=(await read(base+"town/survey-template.csv")).toString().split("\n")[0];
const escape = value => {
  const str=String(value??"").replace(/^(?=[=+@\-\t\r])/,"'");
  return /[",\r\n]/.test(str)?'"'+str.replaceAll('"','""')+'"':str;
};
const rows = features.map(({id,properties:p})=>{
  const {longitude:x,latitude:y,height_m:h,num_floors:k}=p;
  const fields=[!h && "height_m",!k && "num_floors"].filter(Boolean).join(";");
  const row=[id,p.name,x,y,`https://www.openstreetmap.org/?mlat=${y}&mlon=${x}#map=19/${y}/${x}`,
    "P2",fields,h,k,"公道から外観","階数・棟対応・現況を確認","未調査","","","","","","",p.notes,p.zone];
  assert.equal(row.length,header.split(",").length);
  return row.map(escape).join(",");
});
const out=new URL(base+"pulse/",root);
await mkdir(out,{recursive:true});
for (const [path,body] of [["buildings.geojson",JSON.stringify(fc(features))],["manifest.json",JSON.stringify(manifest)],
  ["survey-template.csv",[header,...rows].join("\n")]]) {
  await writeFile(new URL(path,out),body+"\n");
}
