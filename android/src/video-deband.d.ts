declare module 'video-deband' {
  export default class VideoDeband {
    canvas: HTMLCanvasElement;
    constructor(video: HTMLVideoElement, options?: WebGLContextAttributes);
    getStream(): MediaStream;
    getVideo(): Promise<HTMLVideoElement>;
    destroy(): void;
    dispose(): void;
  }
}
