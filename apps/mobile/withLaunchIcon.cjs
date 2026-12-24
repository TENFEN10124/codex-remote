const { withAndroidStyles, withAndroidColors, withDangerousMod } = require('expo/config-plugins')
const { writeFile } = require('node:fs/promises')
const { join } = require('node:path')

// Use the same density-specific launcher artwork on pre-Android 12 starting windows.
module.exports = (config) => {
  config = withAndroidColors(config, (mod) => {
    const colors = (mod.modResults.resources.color ??= [])
    mod.modResults.resources.color = colors.filter((c) => c.$.name !== 'remote_launch_background')
    mod.modResults.resources.color.push({
      $: { name: 'remote_launch_background' },
      _: require('./src/hub.json').palette.canvas,
    })
    return mod
  })
  config = withAndroidStyles(config, (mod) => {
    const styles = mod.modResults.resources.style
    const splash = styles.find((style) => style.$.name === 'Theme.App.SplashScreen')
    const background = splash?.item?.find((item) => item.$.name === 'android:windowBackground')
    if (!background) throw Error('Unexpected Android launch theme')
    background._ = '@drawable/remote_launch'
    return mod
  })
  return withDangerousMod(config, [
    'android',
    async (mod) => {
      const res = join(mod.modRequest.platformProjectRoot, 'app/src/main/res/drawable')
      await writeFile(
        join(res, 'remote_launch.xml'),
        `<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
  <item android:drawable="@color/remote_launch_background"/>
  <item android:gravity="center" android:width="96dp" android:height="96dp"
        android:drawable="@mipmap/ic_launcher_round"/>
</layer-list>
`,
      )
      return mod
    },
  ])
}
