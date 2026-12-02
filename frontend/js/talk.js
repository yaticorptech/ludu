// Live voice talk: an open microphone between the players in a room.
//
// The sound travels phone-to-phone (WebRTC), not through our server, which is why it costs
// nothing to run. The server only tells a newcomer who is already on the call and passes the
// short "how do I reach you" messages between two phones.
import { $, S, toast, ask } from './state.js';

const peers = new Map(); // player id -> { pc, audio, pending: [] }
let local = null; // my microphone stream
let joined = false;
let joining = false;
let muted = false;
let ice = [];
let levelTimer = null;
let speaking = new Set();
let onChange = () => {};

export const isJoined = () => joined;
export const isMuted = () => muted;
export const isSpeaking = (id) => speaking.has(id);
/** How many of the others we are actually connected to right now. */
export const connectedCount = () => [...peers.values()].filter((p) => p.pc.connectionState === 'connected').length;

function send(to, data) {
  if (S.socket) S.socket.emit('rtc:signal', { to, data });
}

function closePeer(id) {
  const p = peers.get(id);
  if (!p) return;
  peers.delete(id);
  p.pc.onicecandidate = p.pc.ontrack = p.pc.onconnectionstatechange = null;
  try {
    p.pc.close();
  } catch {
    /* already closed */
  }
  p.audio.srcObject = null;
  p.audio.remove();
}

function peer(id) {
  let p = peers.get(id);
  if (p) return p;
  const pc = new RTCPeerConnection({ iceServers: ice });
  const audio = document.createElement('audio');
  audio.autoplay = true;
  audio.playsInline = true;
  audio.dataset.peer = id;
  $('#talk-audio').append(audio);
  p = { pc, audio, pending: [], warned: false };
  peers.set(id, p);

  for (const track of local.getTracks()) pc.addTrack(track, local);
  pc.onicecandidate = (e) => e.candidate && send(id, { candidate: e.candidate });
  pc.ontrack = (e) => {
    audio.srcObject = e.streams[0] || new MediaStream([e.track]);
    audio.play().catch(() => {});
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed' && !p.warned) {
      p.warned = true;
      const seat = S.room && S.room.seats.find((s) => s && s.id === id);
      toast(`Could not connect your voice to ${seat ? seat.name : 'a player'} — their network blocks direct calls`, 4200);
    }
    onChange();
  };
  return p;
}

/** I just joined: ring everyone who is already on the call. */
async function call(id) {
  const p = peer(id);
  const offer = await p.pc.createOffer();
  await p.pc.setLocalDescription(offer);
  send(id, { sdp: p.pc.localDescription });
}

export async function onSignal({ from, data }) {
  if (!joined || !data) return;
  try {
    const p = peer(from);
    if (data.sdp) {
      await p.pc.setRemoteDescription(data.sdp);
      for (const c of p.pending.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
      if (data.sdp.type === 'offer') {
        const answer = await p.pc.createAnswer();
        await p.pc.setLocalDescription(answer);
        send(from, { sdp: p.pc.localDescription });
      }
    } else if (data.candidate) {
      if (p.pc.remoteDescription) await p.pc.addIceCandidate(data.candidate).catch(() => {});
      else p.pending.push(data.candidate);
    }
  } catch (err) {
    console.warn('voice signal failed', err);
  }
}

export function onLeft(id) {
  closePeer(id);
  speaking.delete(id);
  onChange();
}

function watchLevels() {
  clearInterval(levelTimer);
  levelTimer = setInterval(() => {
    const now = new Set();
    for (const [id, p] of peers) {
      const rx = p.pc.getReceivers().find((r) => r.track && r.track.kind === 'audio');
      const src = rx && rx.getSynchronizationSources ? rx.getSynchronizationSources()[0] : null;
      if (src && src.audioLevel > 0.02) now.add(id);
    }
    const changed = now.size !== speaking.size || [...now].some((id) => !speaking.has(id));
    speaking = now;
    if (changed) onChange();
  }, 220);
}

function paint() {
  const talk = $('#dock-talk');
  const mute = $('#dock-mute');
  talk.classList.toggle('on', joined);
  talk.setAttribute('aria-label', joined ? 'Leave live voice talk' : 'Start live voice talk');
  talk.title = joined ? 'Leave voice talk' : 'Talk live';
  mute.hidden = !joined;
  document.body.classList.toggle('in-call', joined); // the voice-message button makes way for the mute button
  mute.textContent = muted ? '🔇' : '🎙️';
  mute.classList.toggle('off', muted);
  mute.setAttribute('aria-label', muted ? 'Unmute my microphone' : 'Mute my microphone');
}

export async function join() {
  if (joined || joining) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.RTCPeerConnection) {
    return toast('Live talk needs a secure (https) address — it will work once the game is hosted online', 4200);
  }
  joining = true;
  try {
    local = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (err) {
    joining = false;
    return toast(err && err.name === 'NotAllowedError' ? 'Allow microphone access to talk live' : 'No microphone found');
  }
  const res = await ask('rtc:join');
  joining = false;
  if (res.error) {
    local.getTracks().forEach((t) => t.stop());
    local = null;
    return toast(res.error);
  }
  ice = res.ice || [];
  joined = true;
  muted = false;
  watchLevels();
  paint();
  onChange();
  toast(res.peers.length ? 'You are live — everyone on the call can hear you' : 'Mic is on. Others join by tapping 📞', 2800);
  for (const id of res.peers) call(id).catch((err) => console.warn('voice call failed', err));
}

/** Hang up. `tell` is false when the server already knows (we left the room / lost connection). */
export function leave(tell = true) {
  if (!joined && !local) return;
  if (tell && joined && S.socket && S.socket.connected) S.socket.emit('rtc:leave');
  for (const id of [...peers.keys()]) closePeer(id);
  if (local) local.getTracks().forEach((t) => t.stop());
  local = null;
  joined = false;
  muted = false;
  speaking = new Set();
  clearInterval(levelTimer);
  paint();
  onChange();
}

export function toggleMute() {
  if (!joined || !local) return;
  muted = !muted;
  local.getAudioTracks().forEach((t) => (t.enabled = !muted));
  S.socket.emit('rtc:mute', { muted });
  paint();
  onChange();
}

/** Keep in step with the room: drop people who left the call, hang up if the server dropped us. */
export function sync(room) {
  if (!joined) return;
  const onCall = new Set((room && room.talk ? room.talk : []).map((t) => t.id));
  if (!room || !onCall.has(S.me)) return leave(false);
  for (const id of [...peers.keys()]) if (!onCall.has(id)) closePeer(id);
}

export function init(changed) {
  onChange = changed || onChange;
  $('#dock-talk').addEventListener('click', () => (joined ? leave() : join()));
  $('#dock-mute').addEventListener('click', toggleMute);
  paint();
}

/** For tests and debugging: is sound really arriving from each player? */
export async function debugStats() {
  const out = [];
  for (const [id, p] of peers) {
    let bytes = 0;
    const stats = await p.pc.getStats();
    stats.forEach((r) => {
      if (r.type === 'inbound-rtp' && r.kind === 'audio') bytes += r.bytesReceived || 0;
    });
    out.push({ id, state: p.pc.connectionState, bytes });
  }
  return out;
}
