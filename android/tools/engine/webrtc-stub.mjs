// The Android engine has no WebRTC (node-datachannel is a native module).
// Torrent peers over TCP/uTP still work; WebRTC-only peers are skipped.
export const RTCPeerConnection = undefined
export const RTCSessionDescription = undefined
export const RTCIceCandidate = undefined
export default {}
