import {useState} from "react";

type Props = {
  number: number;
  lyric: string;
  disabled: boolean;
  onPlay: () => void;
  onSave: (value: string) => void;
};

export default function TimelineLyric({number, lyric, disabled, onPlay, onSave}: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null) return (
    <div className="timeline-lyric">
      <button type="button" onClick={onPlay}><b>{lyric}</b></button>
      <button className="lyric-action" type="button" disabled={disabled} aria-label={`Sửa lời câu ${number}`} onClick={()=>setDraft(lyric)}>Sửa lời</button>
    </div>
  );
  function save() {
    if (!draft?.trim() || disabled) return;
    onSave(draft.trim());
    setDraft(null);
  }
  return (
    <div className="timeline-lyric editing">
      <input autoFocus aria-label={`Lời câu ${number}`} value={draft} onChange={e=>setDraft(e.target.value)}
        onKeyDown={e=>{
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") { e.preventDefault(); save(); }
          if (e.key === "Escape") setDraft(null);
        }}/>
      <button className="lyric-action" type="button" disabled={disabled || !draft.trim()} onClick={save}>Lưu lời</button>
      <button className="lyric-action" type="button" onClick={()=>setDraft(null)}>Hủy</button>
    </div>
  );
}
