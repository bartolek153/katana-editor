// anel de log (reporte de bug): antes de tudo, para pegar o log desde o começo
import './src/cloud/logInstall';
import { registerRootComponent } from 'expo';

import App from './App';

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
