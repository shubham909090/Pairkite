type Rect = {x:number;y:number;width:number;height:number};

// Tile displays left to right, with no distortion. Gaps and overlapping origins
// in the OS layout don't waste pixels in the transmitted image.
export function screenLayout(displays: Rect[]) {
  if (!displays.length || displays.some(d=>d.width<=0||d.height<=0)) throw Error('No display available.');
  const total = displays.reduce((n,d)=>n+d.width,0);
  const height = Math.max(...displays.map(d=>d.height));
  const scale = Math.min(1,1920/total,1080/height);
  let offset=0;
  const tiles=displays.map(bounds=>{
    const x=Math.round(offset*scale);
    offset+=bounds.width;
    return {bounds,x,width:Math.round(offset*scale)-x,height:Math.round(bounds.height*scale)};
  });
  return {tiles,width:Math.round(total*scale),height:Math.round(height*scale)};
}
export type ScreenLayout=ReturnType<typeof screenLayout>;

export function desktopPoint(layout:ScreenLayout,x:number,y:number) {
  const tile=layout.tiles.find(t=>x>=t.x && x<t.x+t.width && y>=0 && y<t.height);
  if(!tile)throw Error('That point is outside a display.');
  return {
    x:tile.bounds.x+Math.floor((x-tile.x+0.5)*tile.bounds.width/tile.width),
    y:tile.bounds.y+Math.floor((y+0.5)*tile.bounds.height/tile.height),
  };
}
