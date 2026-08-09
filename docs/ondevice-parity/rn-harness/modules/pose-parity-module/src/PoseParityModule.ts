import { NativeModule, requireNativeModule } from 'expo';

declare class PoseParityModule extends NativeModule<{}> {
  extract(videoPath: string, modelPath: string, fps: number): Promise<string>;
}

export default requireNativeModule<PoseParityModule>('PoseParityModule');
