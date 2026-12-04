/** Display-only reduction. Keep neighbours and time-ordered extrema per screen column.
 * Measurements must continue to use the server's original-vector cursor result.
 */
export function displayEnvelope(points,start,end,columns,{logX=false}={}){
  if(!points.length||!(start<end))return [];
  const lower=x=>{let a=0,b=points.length;while(a<b){const m=(a+b)>>>1;if(points[m][0]<x)a=m+1;else b=m;}return a;};
  const lo=Math.max(0,lower(start)-1),hi=Math.min(points.length,lower(end)+1);
  if(points[lo]?.[0]>end||points[hi-1]?.[0]<start)return [];
  const buckets=Math.max(1,Math.floor(columns)),selected=[lo];let bucket=-1,min=lo,max=lo;
  const useLog=Boolean(logX&&start>0&&end>start);
  const lStart=useLog?Math.log10(start):start;
  const lSpan=useLog?(Math.log10(end)-lStart):(end-start);
  const flush=()=>{if(bucket<0)return;selected.push(...(min===max?[min]:min<max?[min,max]:[max,min]));};
  for(let i=lo;i<hi;i++){
    const vx=useLog?Math.log10(Math.max(1e-30,points[i][0])):points[i][0];
    const next=Math.max(0,Math.min(buckets-1,Math.floor((vx-lStart)/lSpan*buckets)));
    if(next!==bucket){flush();bucket=next;min=max=i;}
    else{if(points[i][1]<points[min][1])min=i;if(points[i][1]>points[max][1])max=i;}
  }
  flush();selected.push(hi-1);
  return [...new Set(selected)].sort((a,b)=>a-b).map(i=>points[i]);
}

/** Compute human-friendly engineering axis ticks (1 / 2 / 2.5 / 5 × 10^n) within [low, high]. */
export function niceTicks(low,high,targetCount=5){
  if(!Number.isFinite(low)||!Number.isFinite(high))return [];
  if(high<low)[low,high]=[high,low];
  const span=high-low;
  if(!(span>0))return [low];
  const count=Math.max(2,Math.min(12,Math.round(targetCount||5)));
  const rawStep=span/Math.max(1,count-1);
  const mag=10**Math.floor(Math.log10(rawStep));
  const norm=rawStep/mag;
  const mult=norm<=1.2?1:norm<=2.2?2:norm<=3.2?2.5:norm<=6?5:10;
  const step=mult*mag;
  const eps=step*1e-7;
  const startIndex=Math.ceil((low-eps)/step);
  const endIndex=Math.floor((high+eps)/step);
  const ticks=[];
  for(let i=startIndex;i<=endIndex&&ticks.length<24;i++){
    const v=i*step;
    const clean=Math.abs(v)<eps?0:Number(v.toPrecision(10));
    if(clean>=low-eps&&clean<=high+eps)ticks.push(clean);
  }
  if(ticks.length<2){
    return [low,low+span*0.5,high].map(v=>Math.abs(v)<eps?0:Number(v.toPrecision(10)));
  }
  return ticks;
}

/** Generate clean logarithmic decade & optional minor ticks for AC/Noise frequency axes. */
export function logTicks(low,high){
  if(!(low>0)||!(high>low))return {major:[],minor:[]};
  const dMin=Math.floor(Math.log10(low));
  const dMax=Math.ceil(Math.log10(high));
  const major=[],minor=[];
  for(let exp=dMin;exp<=dMax;exp++){
    const base=10**exp;
    if(base>=low*0.999&&base<=high*1.001)major.push(base);
    for(const m of [2,3,5]){
      const v=m*base;
      if(v>low&&v<high)minor.push(v);
    }
  }
  return {major,minor};
}

/** Linear interpolation helper for live interactive hover readout (display-only). */
export function sampleAtTime(points,t){
  if(!Array.isArray(points)||!points.length||!Number.isFinite(t))return null;
  if(t<points[0][0]||t>points[points.length-1][0])return null;
  let lo=0,hi=points.length-1;
  while(hi-lo>1){
    const mid=(lo+hi)>>>1;
    if(points[mid][0]<=t)lo=mid;else hi=mid;
  }
  const p=points[lo],q=points[hi];
  if(!p||!q)return null;
  const dx=q[0]-p[0];
  if(!(dx>0))return p[1];
  return p[1]+(q[1]-p[1])*((t-p[0])/dx);
}

export function frameScheduler(draw,request,cancel){
  let frame=null,disposed=false;
  return {schedule(){if(disposed||frame!==null)return;frame=request(()=>{frame=null;if(!disposed)draw();});},
    dispose(){disposed=true;if(frame!==null)cancel(frame);frame=null;}};
}
