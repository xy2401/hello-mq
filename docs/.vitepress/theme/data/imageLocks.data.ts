import { readFileSync } from 'node:fs';
import { parseImageLocks, type ImageLocks } from './dockerAudit';

export declare const data: ImageLocks;

export default {
  watch: '../../../../.env.versions',
  load(files: string[]) {
    if (files.length !== 1) throw new Error('请核对项目根目录的 .env.versions 镜像版本锁。');
    return parseImageLocks(readFileSync(files[0], 'utf8'));
  },
};
