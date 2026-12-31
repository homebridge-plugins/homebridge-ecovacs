/**
 * The emailed code for yeedi and Chinese accounts, which keep the older login.
 *
 * The alpha library had these two requests until 1.0.0-alpha.23. It now only has
 * the ones of the new login (see risk-login.ts), which is not known to work for
 * these accounts, so they are kept here.
 *
 * @param api an alpha-library `EcoVacsAPI` instance
 * @param account the account to verify
 */
export async function sendDeviceCode(api: any, account: string): Promise<void> {
  await api.callVerificationApi('user/sendEmailVerifyCode', {
    encryptEmail: await api.encryptAccount(account),
    verifyType: 'EMAIL_VERIFY_DEVICE',
    supportChar: 'N',
    isForce: 'N',
  })
}

/** Log in with the emailed code. A wrong one throws the library's `InvalidVerificationCode` */
export async function verifyDevice(api: any, account: string, code: string): Promise<void> {
  const result = await api.callVerificationApi('user/verifyDevice', {
    encryptAccount: await api.encryptAccount(account),
    backUpEmail: '',
    verifyCode: code.trim(),
    model: 'Pixel 7',
    system: 'Android 14',
  })
  if (!result?.uid || !result.accessToken) {
    throw new Error('Unexpected verifyDevice response (missing uid or accessToken)')
  }
  await api.loginWithAccountToken(result.uid, result.accessToken)
}
