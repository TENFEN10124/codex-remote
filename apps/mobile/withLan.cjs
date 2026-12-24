const { withAndroidManifest, withMainApplication } = require('expo/config-plugins')
module.exports = (config) => {
  config = withAndroidManifest(config, (mod) => {
    // Private LAN WebSockets use application-layer encryption. Tunnels require WSS.
    mod.modResults.manifest.application[0].$['android:usesCleartextTraffic'] = 'true'
    return mod
  })
  return withMainApplication(config, (mod) => {
    const entry = '    super.onCreate()'
    const hook = 'com.facebook.react.modules.websocket.WebSocketModule.setCustomClientBuilder'
    const app = mod.modResults
    if (app.contents.includes(hook)) return mod
    if (app.language !== 'kt' || !app.contents.includes(entry))
      throw Error('Unexpected Android application template')
    app.contents = app.contents.replace(
      entry,
      entry +
        '\n    ' +
        hook +
        ` { builder ->
      builder.followRedirects(false).followSslRedirects(false).proxy(java.net.Proxy.NO_PROXY)
    }`,
    )
    return mod
  })
}
