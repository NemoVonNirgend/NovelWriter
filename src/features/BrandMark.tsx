/** Decorative next to the app/book name; the approved small-size vector. */
export function BrandMark({className=''}:{className?:string}){
  return <img className={`brand-mark ${className}`.trim()} src="/brand/novel-editor-mark-small.svg" width="28" height="28" alt="" aria-hidden="true" draggable={false}/>;
}
