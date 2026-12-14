const cloud = require('wx-server-sdk')

cloud.init({
  env: cloud.DYNAMIC_CURRENT_ENV
})

const db = cloud.database()
const { authorizeRead } = require('./permissionAuth');
const { deniedResult } = require('./miniappAuth')

async function canReadPhoto(scopes, fileID) {
  if (typeof fileID !== 'string' || !fileID.startsWith('cloud://')) return false
  for (const scope of scopes) {
    const fields = scope === 'inbound' ? ['phonePhotos', 'packagePhotos'] : ['phonePhotos']
    for (const field of fields) {
      const match = await db.collection(scope + '_records').where({ [field]: fileID })
        .field({ _id: true }).limit(1).get()
      if (match.data.length) return true
    }
  }
  return false
}

exports.main = async (event, context) => {
  const { fileID } = event

  try {
    const auth = await authorizeRead(cloud, db, ['inbound', 'outbound'])
    if (!auth.allowed) return deniedResult(auth)
    if (auth.readable && !await canReadPhoto(auth.readable, fileID)) {
      return { success: false, code: 'PERMISSION_DENIED', errMsg: '无权查看该记录的图片' }
    }

    const result = await cloud.getTempFileURL({
      fileList: [fileID]
    })

    if (result.fileList && result.fileList.length > 0) {
      // 返回真实URL，可用于添加图片处理参数
      return {
        success: true,
        realUrl: result.fileList[0].tempFileURL
      }
    } else {
      return {
        success: false,
        errMsg: '获取URL失败'
      }
    }
  } catch (err) {
    return {
      success: false,
      errMsg: err.message
    }
  }
}
