//! A publication for one recipient. Resolve the same catalog and layers as
//! the house, then freeze just the reachable graph. The receiver never
//! discovers the house catalog or uses the editor's draft/history files.
use super::*;
use crate::core::studio::snapshot::{Selection, Source as SelectionSource};
use crate::packs::{bindings::ActionPack, lines::Book, model::Info};
use ai_fairy::solo::Manifest;
use patch::RuleOverride;
use serde_json::Value;

const BAD:&str="独立程序的单宠动作快照无效。";
const LIMIT_ROOTS:usize=256;

#[derive(Serialize,Deserialize)]
#[serde(deny_unknown_fields,rename_all="camelCase")]
struct Frozen {
    kind:String,
    origin:SourceRef,
    dependencies:Vec<Dependency>,
    library:Library,
}
#[derive(Default,Serialize,Deserialize)]
#[serde(deny_unknown_fields,rename_all="camelCase")]
pub(in crate::packs) struct Program{
    sources:BTreeMap<String,Frozen>,
    roots:BTreeSet<String>,
    layers:Vec<Layer>,
    rules:Vec<RuleOverride>,
}

fn independent(rule:&RuleOverride)->bool{
    rule.valid()&&rule.enabled
        && !matches!(rule.condition.as_deref(),Some("near"|"familiar"))
        && rule.event!="pet.arrive"
}
fn single(l:&Library)->Result<(),String>{
    if !l.dependencies.is_empty() || !l.rules.is_empty() || !l.hidden.is_empty(){return Err(BAD.into())}
    for a in &l.atoms{
        if a.required_slots.unwrap_or(1)!=1 || a.id.starts_with("duet:") ||
            a.capabilities.iter().any(|c|c!="body") {
            return Err(format!("{} 要求伙伴或额外舞台能力",a.id))
        }
        if !a.entries.iter().any(|e|e!="demo"){return Err(format!("{} 仅供演示",a.id))}
    }
    for c in &l.composites {
        if c.slots!=1{return Err(format!("{} 需要 {} 个永久角色",c.id,c.slots))}
        if !c.entries.iter().any(|e|e!="demo"){return Err(format!("{} 仅供演示",c.id))}
        let mut body=false;
        // Inspect every branch, even if the default route never reaches it.
        for segment in &c.segments{
            for step in &segment.steps{
                if step.slot!=Some(0) || !matches!(step.kind.as_str(),"body"|"dialogue"){
                    return Err(format!("{} → {} → {} 使用无法单独执行的 {} 或其他角色槽",c.id,segment.id,step.id,step.kind));
                }
                if step.kind=="body"{
                    if !l.atoms.iter().any(|a|Some(&a.id)==step.action.as_ref()){
                        return Err(format!("{} → {} 未找到身体动作原子",c.id,step.id))
                    }
                    body=true
                }
            }
        }
        if !body{return Err(format!("{} 没有可播放的身体动作",c.id))}
    }
    Ok(())
}

fn empty(lib:&Library)->Library{
    Library{atoms:vec![],composites:vec![],rules:vec![],dependencies:vec![],hidden:vec![],
        format:lib.format.clone(),version:lib.version,id:lib.id.clone(),name:lib.name.clone(),
        revision:lib.revision,major:lib.major}
}
fn appearance(m:&Manifest,packed:bool)->String{
    if packed{format!("pack-{}",&m.release[..24])}else{m.pet.builtin.clone()}
}
fn real_slot(info:Option<&Info>,id:&str,lib:&Library,candidates:Option<Vec<Candidate>>,view:&Value)->Result<(),String>{
    let available=match info{
        None=>id.strip_prefix("core:").is_some_and(crate::packs::valid_action),
        Some(i)=>i.solo_direct(id,lib,candidates,view)?,
    };
    if !available{return Err(format!("{id} 在保留的形象和显示模式中没有有效素材或片段"))}
    Ok(())
}
struct Trace<'a>{
    shelf:&'a Shelf,
    info:Option<&'a Info>,
    view:&'a Value,
    owner:&'a str,
    before:&'a str,
    after:String,
    pet:String,
    remove:bool,
    excluded:&'a mut Vec<String>,
    result:Program,
}
impl Trace<'_>{
    fn remap(&self,id:&str)->String{
        if id==self.before{self.after.clone()}else{id.to_owned()}
    }
    fn binding(&self,source:&str,id:&str,lib:&Library)->Result<Option<Layer>,String>{
        let Some(info)=self.info else{real_slot(None,id,lib,None,self.view)?;return Ok(None)};
        let layers=self.shelf.layers_for(Some(source),self.owner,self.before,id);
        let selected=layers.into_iter().flatten().next();
        let choices=match selected{
            Some(None)=>return Err(format!("{id} 已在本只或作品中明确清空")),
            Some(Some(pool))=>Some(pool),
            None=>info.action_pack.as_ref().and_then(|pack|pack.bindings.get(id)).cloned()
        };
        let Some(mut pool)=choices else{real_slot(self.info,id,lib,None,self.view)?;return Ok(None)};
        if info.model.is_none(){pool.retain(|c|c.clip.is_none())}
        let keys=info.asset_keys();
        for (n,c) in pool.iter().enumerate(){
            c.check(&keys,&info.assets,info.model.as_ref()).map_err(|e|format!("{source}/{id} 候选 {} · {e}",n+1))?;
        }
        if pool.is_empty(){return Err(format!("{id} 的候选均已随模型移除"))}
        real_slot(self.info,id,lib,Some(pool.clone()),self.view)?;
        Ok(Some(Layer{pet_id:self.pet.clone(),appearance_id:self.after.clone(),source_id:self.remap(source),
            action_id:id.into(),work:false,candidates:Some(pool)}))
    }
    fn collect(&mut self,source:&str,id:&str,entry:&str)->Result<String,String>{
        let item=self.shelf.compiled.items.get(&format!("{source}:{id}")).ok_or("没有该版本的已发布动作")?;
        if let Some(reason)=&item.reason{return Err(reason.clone())}
        let expected=if entry=="line"{"rule"}else{entry};
        if !item.entry.entries.iter().any(|e|e==expected) || (entry=="line" && item.atom.is_none()){
            return Err(format!("{} 不允许从本入口触发",item.entry.name))
        }
        if item.source_kind=="pack"&&source!=self.before{return Err("需要另一只精灵的角色包".into())}
        let linked=self.shelf.library(source)?;
        let mut subset=empty(linked);
        compiler::include(&mut subset,linked,id,&mut BTreeSet::new())?;
        single(&subset)?;
        let mut layers=vec![];
        for atom in &subset.atoms{
            if let Some(layer)=self.binding(source,&atom.id,linked)?{layers.push(layer)}
        }
        let target=self.remap(source);
        let key=format!("{target}/{id}");
        if self.result.roots.len()>=LIMIT_ROOTS&&!self.result.roots.contains(&key){return Err("单宠入口超过 256 个".into())}
        let mut origin=item.entry.source.clone();
        origin.source_id=target.clone();
        let part=self.result.sources.entry(target).or_insert_with(|| Frozen{
            kind:item.source_kind.into(), origin,
            dependencies:self.shelf.compiled.locks.get(source).cloned().unwrap_or_default(),
            library:empty(linked),
        });
        let mut included=part.library.atoms.iter().map(|a|a.id.clone())
            .chain(part.library.composites.iter().map(|c|c.id.clone())).collect();
        compiler::include(&mut part.library,linked,id,&mut included)?;
        for layer in layers{
            if !self.result.layers.contains(&layer){self.result.layers.push(layer)}
        }
        self.result.roots.insert(key.clone());
        Ok(key)
    }
    fn select(&mut self,label:&str,key:&str,entry:&str,fallback:bool)->Result<Option<String>,String>{
        let (source,mut id)=action_reference(key)?;
        let mut seen=BTreeSet::new();
        loop {
            if !seen.insert(id){return Err(format!("{label} · {key} 动作回退循环"))}
            let error=match self.collect(source,id,entry){
                Ok(value)=>return Ok(Some(value)),
                Err(e)=>e,
            };
            let item=self.shelf.compiled.items.get(&format!("{source}:{id}"));
            let alternative=item.and_then(|item|item.atom.as_ref().and_then(|a|a.fallback.as_deref())
                .or_else(||item.composite.as_ref().and_then(|c|c.fallback.as_deref())));
            if let Some(next)=alternative.filter(|_|fallback){
                self.excluded.push(format!("{label} · {source}/{id} · {error}。改用已声明的 {next}。"));
                id=next;
                continue
            }
            let message=format!("{label} · {source}/{id} · {error}");
            if !self.remove{return Err(format!("{message}。请修改来源或明确移除不可用项后重新预检。"))}
            self.excluded.push(format!("已移除 {message}"));
            return Ok(None)
        }
    }
}

impl Shelf{
    pub(in crate::packs) fn freeze(
        &self, manifest:&mut Manifest,selected:&Selection,info:Option<&Info>,
        view:&Value,book:Option<&mut Book>,excluded:&mut Vec<String>,
    )->Result<Option<Program>,String>{
        self.verify()?;
        let owner=match &selected.source{SelectionSource::Pet{id}=>id.as_str(),SelectionSource::Work{..}=>""};
        let before=info.map_or(manifest.pet.builtin.as_str(),|i|i.pack_id.as_str());
        let mut t=Trace{shelf:self,info,view,owner,before,after:appearance(manifest,info.is_some()),
            pet:format!("pet-{}",manifest.release), remove:selected.remove_unavailable,excluded,result:Program::default()};
        let mut shortcuts=vec![];
        if selected.extras.len()>4{return Err("最多追加 4 个快捷动作".into())}
        for key in &selected.extras {action_reference(key)?;}
        for key in manifest.pet.shortcuts.iter().chain(&selected.extras){
            let resolved=if key.contains('/'){t.select("快捷入口",key,"shortcut",true)?}else{Some(key.clone())};
            if let Some(name)=resolved.filter(|k|!shortcuts.contains(k)){shortcuts.push(name)}
        }
        if shortcuts.len()>4{return Err("快捷入口最多 4 项，请取消一项追加动作或修改原件。".into())}
        manifest.pet.shortcuts=shortcuts;
        if let Some(book)=book{
            book.map_single_actions(|line,key| t.select(&format!("台词 {line}"),key,"line",true))?;
        }
        if selected.behavior&&!owner.is_empty(){
            for rule in self.index.rules.iter().filter(|r|r.pet_id==owner&&r.appearance_id==before&&r.enabled){
                if !independent(rule){
                    t.excluded.push(format!("已排除规则 {} · 需要伙伴、关系或跨程序事件。",rule.rule_id));
                    continue
                }
                let key=format!("{}/{}",rule.source_id,rule.action_id);
                let Some(chosen)=t.select(&format!("规则 {}",rule.rule_id),&key,"rule",rule.allow_fallback)? else{continue};
                let (source,action)=action_reference(&chosen)?;
                t.result.rules.push(RuleOverride{source_id:source.into(),action_id:action.into(),pet_id:t.pet.clone(),
                    appearance_id:t.after.clone(),..rule.clone()});
            }
        }
        t.result.rules.sort_by(|a,b|a.order.cmp(&b.order).then(a.rule_id.cmp(&b.rule_id)));
        if let Some(lib)=info.and_then(|i|i.action_pack.as_ref()?.library.as_ref()){
            for c in lib.composites.iter().filter(|c|c.slots!=1){
                t.excluded.push(format!("已排除 {} · 需要 {} 个永久角色。",c.id,c.slots));
            }
        }
        self.verify()?;
        Ok((!t.result.roots.is_empty()).then_some(t.result))
    }
}
