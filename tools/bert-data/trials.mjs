// Synthetic map at Maroot, 11:00. Attribute counts come from replay.fixture.
export function trials() {
  const rows = [];
  function test(text,age,patch,value,clarify=false) {
    const base={site:"09",day:"2026-06-13",hour:11,metric:"hour",age,forecast:false};
    const conditions={...base,...patch};
    const operation=conditions.metric==="sum"?"sum":"lookup";
    rows.push({id:"edit-"+(rows.length+1),text,base,history:[],expected:{conditions,value,clarify,operation}});
  }
  const all={hour:5,range:[5,23],metric:"sum"};
  test("性別の条件は解除しないで、時間だけ外して",8,all,114);
  test("性別の方だけ解除、時間の方はそのまま",9,{age:null},120);
  test("時間をリセットしても年代には触らないで",2,all,114);
  test("年代を消して、時間は残して",3,{age:null},120);
  test("性別の絞り込みをやめたくない",9,{},6);
  test("年代の指定は外さないで",3,{},3);
  test("14時じゃなくて16時にして",null,{hour:16},120);
  test("14時で確定、16時の話は忘れて",null,{hour:14},120);
  test("14時ではありません。希望は16時",null,{hour:16},120);
  test("男性じゃなくて女性に変更",null,{age:9},6);
  test("女性で決定。男性は取り消し",null,{age:9},6);
  test("20代から30代に変更",2,{age:3},3);
  test("30代が正しい。20代は間違い",null,{age:3},3);
  test("30代の女性にして",null,{},null,true);
  test("20代から30代の通行量",null,{},null,true);
  test("20代と40代だけ合わせて",null,{},null,true);
  test("14時か16時か迷ってる",null,{},null,true);
  test("20代か30代かまだ決められない",null,{},null,true);
  test("女性にして",null,{age:9},6);
  test("13時台の人数を見せて",3,{hour:13},12);
  return rows;
}

// Second set kept apart from the edits used to design the scope guard.
export function extraTrials() {
  const rows = [];
  function test(text,age,patch,value,clarify=false) {
    const base={site:"09",day:"2026-06-13",hour:11,metric:"hour",age,forecast:false};
    const conditions={...base,...patch};
    const operation=conditions.metric==="sum"?"sum":"lookup";
    rows.push({id:"extra-"+(rows.length+1),text,base,history:[],expected:{conditions,value,clarify,operation}});
  }
  const all={hour:5,range:[5,23],metric:"sum"};
  test("年代の指定は維持、時刻だけクリアして",2,all,114);
  test("時刻はそのままで、性別の指定を外して",8,{age:null},120);
  test("年代をリセットしないで",3,{},3);
  test("性別は残したまま時間を解除して",9,all,114);
  test("15時にする。違った、12時で",null,{hour:12},120);
  test("13時を採用。15時はやめとく",null,{hour:13},120);
  test("女性と言ったけど男性に訂正",null,{age:8},6);
  test("男性でお願いします。女性ではありません",null,{age:8},6);
  test("40代をやめて30代に切り替えて",null,{age:3},3);
  test("20代と40代の合計が知りたい",null,{},null,true);
  test("男性で30代に絞って",null,{},null,true);
  test("12時と15時で迷ってます",null,{},null,true);
  return rows;
}
