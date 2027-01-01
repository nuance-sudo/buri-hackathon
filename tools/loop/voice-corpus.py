"""Run at repo root after npm run build with pyopenjtalk-plus==0.4.1.post11 and ffmpeg.
HTS Voice Mei, MMDAgent Project Team, Copyright 2009–2013 Nagoya Institute of Technology, CC BY 3.0.
https://creativecommons.org/licenses/by/3.0/
"""
import json
import pathlib
import subprocess
import wave

import numpy as np
import pyopenjtalk

out = pathlib.Path('.artifacts/asr/audio')
out.mkdir(parents=True, exist_ok=True)
names = json.loads(subprocess.check_output(['node','--input-type=module','-e',
    'import {cameraNames} from "./dist/conversation/assist.js";console.log(JSON.stringify(cameraNames))']))
cases = [(name + 'の人通りを教えて') for name in names] + [
    '昨日13時の親水広場とマルート前の20代を比較',
    '総曲輪フェリオと中央通りの女性を比較',
    'マルート前と地下道南口の15時の人通りを比較',
    '富山駅北口の西と北口の東を比べて',
    '昨日の市民プラザと北陸銀行の男性を比較',
    'えー、マルート前と親水広場を比較',
    'あの、総曲輪フェリオとユウタウンの30代を比較',
    'えっと、中央通りと千石町通りを比べて',
    '総曲輪の人通りを教えて','北口の人通りを教えて','富山駅の人通りを教えて',
    '昨日の13時にして','女性だけにして','えー、時間を変えて','', '']
readings = {'・':'','CIC':'シック','NPC':'エヌピーシー','SOGAWA BASE':'ソーガワベース',
    '旧P.O.BOX':'キューピーオーボックス','総曲輪':'ソーガワ','親水':'シンスイ','千石町':'センゴクマチ'}
manifest=[]
for i,reference in enumerate(cases,1):
    name=f'{i:02}.wav'
    if reference:
        text=reference
        for raw, kana in readings.items(): text=text.replace(raw,kana)
        print(i,reference,pyopenjtalk.g2p(text,kana=True))
        audio,rate=pyopenjtalk.tts(text)
        subprocess.run(['ffmpeg','-loglevel','error','-y','-f','s16le','-ar',str(rate),'-ac','1',
             '-i','pipe:0','-ar','16000',str(out/name)],input=np.clip(audio,-32768,32767).astype('<i2').tobytes(),check=True)
    else:
        samples=np.zeros(32000) if i==len(cases)-1 else np.random.default_rng(222).normal(0,600,32000)
        with wave.open(str(out/name),'wb') as w:
            w.setparams((1,2,16000,0,'NONE',''));w.writeframes(samples.astype('<i2').tobytes())
    manifest.append(dict(file=name,reference=reference))
(out/'cases.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2))
