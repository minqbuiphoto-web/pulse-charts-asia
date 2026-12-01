import "./audio-lab.css";
import AudioProTools from "./audio-pro-tools";

export default function AudioLabPage() {
  return <main className="audio-lab-page">
    <header className="audio-hero">
      <div>
        <p className="audio-kicker"><span>05</span> PULSE AUDIO TOOLKIT</p>
        <h1>Shape the sound.<br/><em>Keep it local.</em></h1>
        <p>Đổi tông, chỉnh tempo, tạo beat karaoke và remaster bài hát trên máy.</p>
      </div>
      <div className="audio-signal" aria-hidden="true"><span className="signal-orbit"/><span className="signal-core">PULSE<br/><b>LAB</b></span><div>{Array.from({ length: 28 }, (_, index) => <i key={index}/>)}</div></div>
      <div className="local-badge"><i/> PRIVATE MODE <span>100% ON-DEVICE</span></div>
    </header>

    <AudioProTools/>
  </main>;
}
