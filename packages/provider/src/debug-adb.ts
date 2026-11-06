import AdbKit from '@devicefarmer/adbkit';
console.log('type:', typeof AdbKit);
console.log('keys:', Object.keys(AdbKit));
console.log('has default:', Object.prototype.hasOwnProperty.call(AdbKit, 'default'));
console.log('createClient:', typeof (AdbKit as any).createClient);
if ((AdbKit as any).default) {
  console.log('default type:', typeof (AdbKit as any).default);
  console.log('default.createClient:', typeof (AdbKit as any).default.createClient);
}
process.exit(0);
