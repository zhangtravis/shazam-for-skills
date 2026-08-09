import { registerWebModule, NativeModule } from 'expo';

class PoseParityModule extends NativeModule<{}> {}

export default registerWebModule(PoseParityModule, 'PoseParityModule');
