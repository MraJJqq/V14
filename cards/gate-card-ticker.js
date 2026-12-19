export function normalizeGateCardTicker(row){
 const contract=String(row?.contract||""),last=Number(row?.last);
 if(!contract||!Number.isFinite(last)||last<=0)return null;
 const change=row?.change_price==null?NaN:Number(row.change_price);
 let open=Number.isFinite(change)?last-change:NaN;
 if(!(open>0)){
  const percentage=row?.change_percentage==null?NaN:Number(row.change_percentage);
  if(Number.isFinite(percentage)&&percentage>-100)open=Number((last/(1+percentage/100)).toPrecision(12));
 }
 return open>0&&Number.isFinite(open)?Object.freeze({contract,last,open}):null;
}
