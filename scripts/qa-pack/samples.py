from pathlib import Path
import json,hashlib,struct,random,zlib
import sys
base=Path(sys.argv[1])
def chunk(name,data):
 return struct.pack('>I',len(data))+name+data+struct.pack('>I',zlib.crc32(name+data))
def save(path,w,h,seed):
 r=random.Random(seed)
 raw=b''.join(b'\x00'+r.randbytes(w*4) for _ in range(h))
 path.write_bytes(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,6,0,0,0))+chunk(b'IDAT',zlib.compress(raw,0))+chunk(b'IEND',b''))
for spec in [('A',3,174),('B',9,94)]:
 case,tail,mini=spec
 root=base/case
 root.mkdir(exist_ok=True,parents=True)
 desc={'format':'ai-fairy','schemaVersion':3,'name':'合成图集 '+case,'appearance':'look.json'}
 (root/'manifest.json').write_text(json.dumps(desc,ensure_ascii=False), encoding="utf8")
 assets={}
 for n,(side,cols,rows) in enumerate([(384,7,2)]*9+[(384,3,tail//3),(mini,1,1)]):
  f=f's{n}.png'
  save(root/f,cols*side,rows*side,7300*n+ord(case))
  assets[f's{n}']={'type':'spritesheet','src':f,'frameWidth':side,'frameHeight':side,'columns':cols,'rows':rows,'frameCount':cols*rows,'fps':12}
 (root/'look.json').write_text(json.dumps({'assets':assets,'actions':{'idle':list(assets),'happy':['s10','s1','s0']}}))
 sizes=sum(p.stat().st_size for p in root.glob('*'))
 print(case,sizes,round(sizes/1048576,3),'MiB',sum(a['frameCount'] for a in assets.values()),'frames',flush=True)
 (base/(case+'.sha')).write_text(''.join(hashlib.sha256(p.read_bytes()).hexdigest()+'  '+p.name+'\n' for p in sorted(root.glob('*'))))
