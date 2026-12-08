type Props = {
  number: number;
  lyric: string;
  disabled: boolean;
  onPlay: () => void;
  onFocus: () => void;
  onSave: (value: string) => void;
};

export default function TimelineLyric({number, lyric, disabled, onPlay, onFocus, onSave}: Props) {
  return (
    <div className="timeline-lyric">
      <input aria-label={`Lời câu ${number}`} value={lyric} disabled={disabled}
        onFocus={onFocus} onChange={event=>onSave(event.target.value)}
        onKeyDown={event=>{
          if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur();
        }}/>
      <button className="lyric-action" type="button" aria-label={`Nghe lại câu ${number}`}
        title="Nghe lại câu này" onClick={onPlay}>▶</button>
    </div>
  );
}
