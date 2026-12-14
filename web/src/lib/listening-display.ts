import {useEffect,useState} from "react";
export type Theme="system"|"day"|"night";
export type Scale="small"|"normal"|"large";
const themeKey="lingting.ui.theme",sizeKey="lingting.ui.font";
function read(key:string){
 try{return localStorage.getItem(key)}catch{return null}
}
function themeValue():Theme{
 const name=read(themeKey);
 return name==="day"||name==="night"?name:"system";
}
function sizeValue():Scale{
 const name=read(sizeKey);
 return name==="large"||name==="small"?name:"normal";
}
function store(key:string,value:string){
 try{localStorage.setItem(key,value)}catch{/* Use the current session when storage is unavailable. */}
}
const os=matchMedia("(prefers-color-scheme: dark)");
export const initialTone=()=>themeValue()==="system"?(os.matches?"night":"day"):themeValue();
export function useDisplay(){
 const [theme,changeTheme]=useState(themeValue);
 const [scale,changeScale]=useState(sizeValue);
 const [dark,setDark]=useState(os.matches);
 useEffect(()=>{
   const system=()=>setDark(os.matches);
   const sync=(e:StorageEvent)=>{
     if(e.key===themeKey||e.key===null)changeTheme(themeValue());
     if(e.key===sizeKey||e.key===null)changeScale(sizeValue());
   };
   os.addEventListener("change",system);window.addEventListener("storage",sync);
   return ()=>{os.removeEventListener("change",system);window.removeEventListener("storage",sync)};
 },[]);
 return {
  theme,scale,tone:theme==="system"?(dark?"night":"day"):theme,
  setTheme:(value:Theme)=>{changeTheme(value);store(themeKey,value)},
  setScale:(value:Scale)=>{changeScale(value);store(sizeKey,value)}
 };
}
