// Small, uncompressed OPC packages. Only fixed ASCII paths enter the ZIP directory.
const encoder=new TextEncoder();
function zip(files,type){
  const parts=[],directory=[];
  let offset=0;
  for(const [path,xml] of Object.entries(files)){
    const name=encoder.encode(path), bytes=encoder.encode(xml);
    let crc=-1;
    for(const byte of bytes){
      crc^=byte;
      for(let i=0;i<8;i++) crc=(crc>>>1)^((crc&1)?0xedb88320:0);
    }
    const header=new DataView(new ArrayBuffer(30));
    header.setUint32(0,0x04034b50,true);
    header.setUint16(4,20,true);
    header.setUint16(12,33,true);
    header.setUint32(14,~crc,true);
    for(const i of [18,22]) header.setUint32(i,bytes.length,true);
    header.setUint16(26,name.length,true);
    const record=new DataView(new ArrayBuffer(46));
    record.setUint32(0,0x02014b50,true);
    record.setUint16(4,20,true);
    new Uint8Array(record.buffer).set(new Uint8Array(header.buffer,4),6);
    record.setUint32(42,offset,true);
    parts.push(header,name,bytes);
    directory.push(record,name);
    offset+=30+name.length+bytes.length;
  }
  const end=new DataView(new ArrayBuffer(22));
  end.setUint32(0,0x06054b50,true);
  for(const i of [8,10]) end.setUint16(i,directory.length/2,true);
  end.setUint32(12,directory.reduce((n,x)=>n+x.byteLength,0),true);
  end.setUint32(16,offset,true);
  return new Blob([...parts,...directory,end],{type});
}
const ns="http://schemas.openxmlformats.org/";
const rel=ns+"officeDocument/2006/relationships";
const mime="application/vnd.openxmlformats-officedocument.";
const escape=s=>s.replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu,"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
function links(...items){
  return '<Relationships xmlns="'+ns+'package/2006/relationships">'+items.map(([kind,path],i)=>'<Relationship Id="r'+i+'" Type="'+rel+'/'+kind+'" Target="'+path+'"/>').join("")+'</Relationships>';
}
function pack(parts,types,root,type){
  parts["_rels/.rels"]=links(["officeDocument",root]);
  parts["[Content_Types].xml"]='<Types xmlns="'+ns+'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'+
    Object.entries(types).map(([path,t])=>'<Override PartName="/'+path+'" ContentType="'+mime+t+'+xml"/>').join("")+'</Types>';
  return zip(parts,mime+type);
}
export function word(text){
  const root="word/document.xml";
  const body=text.split(/\r?\n/).map((s,i)=>'<w:p><w:r><w:rPr>'+(!i?'<w:b/><w:color w:val="006858"/><w:sz w:val="34"/>':'<w:sz w:val="24"/>')+'</w:rPr><w:t xml:space="preserve">'+escape(s)+'</w:t></w:r></w:p>').join("");
  return pack({[root]:'<w:document xmlns:w="'+ns+'wordprocessingml/2006/main"><w:body>'+body+'</w:body></w:document>'},{[root]:"wordprocessingml.document.main"},root,"wordprocessingml.document");
}
const attrs=' xmlns:p="'+ns+'presentationml/2006/main" xmlns:a="'+ns+'drawingml/2006/main" xmlns:r="'+rel+'"';
const tree='<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>';
const colors=['dk1','lt1','dk2','lt2','accent1','accent2','accent3','accent4','accent5','accent6','hlink','folHlink'];
function theme(){
  const palette=['08151B','FFFFFF','152933','E2F8EF','36F5AC','6ACBFF','FFA861','FFCDEC','D2ED86','BDACFF','83CBFF','CCABFF'];
  const fill='<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  return '<a:theme name="RobotCYB"'+attrs+'><a:themeElements><a:clrScheme name="RobotCYB">'+colors.map((k,i)=>'<a:'+k+'><a:srgbClr val="'+palette[i]+'"/></a:'+k+'>').join("")+'</a:clrScheme><a:fontScheme name="Arial">'+['majorFont','minorFont'].map(k=>'<a:'+k+'><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:'+k+'>').join("")+'</a:fontScheme><a:fmtScheme name="RobotCYB"><a:fillStyleLst>'+fill.repeat(3)+'</a:fillStyleLst><a:lnStyleLst>'+('<a:ln>'+fill+'</a:ln>').repeat(3)+'</a:lnStyleLst><a:effectStyleLst>'+'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)+'</a:effectStyleLst><a:bgFillStyleLst>'+fill.repeat(3)+'</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>';
}
function box(id,y,height,text,size,color){
  return '<p:sp><p:nvSpPr><p:cNvPr id="'+id+'" name="Блок '+id+'"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="800000" y="'+y+'"/><a:ext cx="10592000" cy="'+height+'"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr><a:normAutofit/></a:bodyPr><a:lstStyle/>'+text.split("\n").map(line=>'<a:p><a:r><a:rPr lang="ru-RU" sz="'+size+'" b="'+Number(id!==4)+'"><a:solidFill><a:srgbClr val="'+color+'"/></a:solidFill><a:latin typeface="Arial"/></a:rPr><a:t>'+escape(line)+'</a:t></a:r></a:p>').join("")+'</p:txBody></p:sp>';
}
function pages(text){
  const result=[];
  for(const chunk of text.trim().split(/\n(?=\s*(?:[#*]+\s*)?(?:слайд|slide)\s*\d)/iu)){
    const lines=chunk.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
    if(!lines.length) continue;
    const title=lines[0].length<=68?lines.shift():"RobotCYB";
    let block=[];
    for(const line of lines){
      for(const row of line.match(/.{1,46}(?:\s|$)|.{1,46}/gu)??[line]){
        if(block.length===8){result.push([title,block.join("\n")]);block=[];}
        block.push(row.trimEnd());
      }
    }
    result.push([title,block.join("\n")]);
  }
  return result;
}
export function slides(text){
  const list=pages(text);
  if(!list.length||list.length>32) return null;
  const root='ppt/presentation.xml', master='ppt/slideMasters/slideMaster1.xml',layout='ppt/slideLayouts/slideLayout1.xml';
  const types={[root]:'presentationml.presentation.main',[master]:'presentationml.slideMaster',[layout]:'presentationml.slideLayout','ppt/theme/theme1.xml':'theme'};
  const parts={
    [root]:'<p:presentation'+attrs+'><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="r0"/></p:sldMasterIdLst><p:sldIdLst>'+list.map((_,i)=>'<p:sldId id="'+(256+i)+'" r:id="r'+(i+1)+'"/>').join("")+'</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>',
    'ppt/_rels/presentation.xml.rels':links(['slideMaster','slideMasters/slideMaster1.xml'],...list.map((_,i)=>['slide','slides/slide'+(i+1)+'.xml'])),
    [master]:'<p:sldMaster'+attrs+'><p:cSld>'+tree+'</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" '+colors.slice(4).map(k=>k+'="'+k+'"').join(" ")+'/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="r0"/></p:sldLayoutIdLst></p:sldMaster>',
    'ppt/slideMasters/_rels/slideMaster1.xml.rels':links(['slideLayout','../slideLayouts/slideLayout1.xml'],['theme','../theme/theme1.xml']),
    'ppt/theme/theme1.xml':theme(),
    [layout]:'<p:sldLayout'+attrs+' type="blank"><p:cSld>'+tree+'</p:spTree></p:cSld></p:sldLayout>',
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels':links(['slideMaster','../slideMasters/slideMaster1.xml'])
  };
  list.forEach(([title,body],i)=>{
    const file="slide"+(i+1)+".xml";
    types["ppt/slides/"+file]="presentationml.slide";
    parts["ppt/slides/_rels/"+file+".rels"]=links(['slideLayout','../slideLayouts/slideLayout1.xml']);
    parts["ppt/slides/"+file]='<p:sld'+attrs+'><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="08151B"/></a:solidFill></p:bgPr></p:bg>'+tree+
      box(2,340000,500000,'RobotCYB     /     '+(i+1)+' из '+list.length,1600,'36F5AC')+
      box(3,1050000,1450000,title,3000,'FFFFFF')+box(4,2700000,3800000,body,1900,'E2F8EF')+'</p:spTree></p:cSld></p:sld>';
  });
  return pack(parts,types,root,"presentationml.presentation");
}

 // All values are literal strings, including leading zeroes and formula-like text.
export function spreadsheet(rows){
  const root="xl/workbook.xml",sheet="xl/worksheets/sheet1.xml";
  const xml=' xmlns="'+ns+'spreadsheetml/2006/main"';
  const lines=rows.map((row,i)=>'<row r="'+(i+1)+'">'+row.map((v,j)=>{
    const ref=String.fromCharCode(65+j)+(i+1);
    if(Number.isFinite(v)) return '<c r="'+ref+'" t="n"><v>'+v+'</v></c>';
    return '<c r="'+ref+'" t="inlineStr"><is><t xml:space="preserve">'+escape(v)+'</t></is></c>';
  }).join("")+'</row>').join("");
  return pack({
    [root]:'<workbook'+xml+' xmlns:r="'+rel+'"><sheets><sheet name="Таблица" sheetId="1" r:id="r0"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':links(['worksheet','worksheets/sheet1.xml']),
    [sheet]:'<worksheet'+xml+'><cols><col min="1" max="'+rows[0].length+'" width="25" customWidth="1"/></cols><sheetData>'+lines+'</sheetData><autoFilter ref="A1:'+String.fromCharCode(64+rows[0].length)+rows.length+'"/></worksheet>'
  },{[root]:"spreadsheetml.sheet.main",[sheet]:"spreadsheetml.worksheet"},root,"spreadsheetml.sheet");
}
