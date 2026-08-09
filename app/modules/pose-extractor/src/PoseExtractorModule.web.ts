import { registerWebModule, NativeModule } from 'expo';

class PoseExtractorModule extends NativeModule<{}> {}

export default registerWebModule(PoseExtractorModule, 'PoseExtractorModule');
