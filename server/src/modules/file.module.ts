import {
  Controller, Get, Post, Query, Body, Param, Injectable, Module,
  HttpException, HttpStatus, UseInterceptors, UploadedFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { FileCategory, FileItem } from '../database/entities';
import { UPLOAD_DIR } from '../common/paths';

/** H3 修复：上传白名单（拒绝 svg/html 等可执行脚本载体）+ 大小上限 */
const ALLOWED_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.mp4', '.webm', '.mov']);
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

@Injectable()
export class FileService {
  constructor(
    @InjectRepository(FileCategory) private catRepo: Repository<FileCategory>,
    @InjectRepository(FileItem) private fileRepo: Repository<FileItem>,
  ) {}

  async categories(all?: string) {
    const list = await this.catRepo.find({ order: { id: 'ASC' } });
    const build = (pid: number): any[] =>
      list.filter((c) => c.pid === pid).map((c) => ({ ...c, children: build(c.id) }));
    return all ? list : build(0);
  }

  async saveCategory(body: any) {
    const name = String(body.name || '').trim();
    if (!name) throw new HttpException('分类名称不能为空', HttpStatus.BAD_REQUEST);
    if (body.id) {
      const c = await this.catRepo.findOne({ where: { id: Number(body.id) } });
      if (!c) throw new HttpException('分类不存在', HttpStatus.BAD_REQUEST);
      c.name = name;
      return this.catRepo.save(c);
    }
    return this.catRepo.save(this.catRepo.create({ name, pid: Number(body.pid || 0) }));
  }

  async deleteCategory(id: number) {
    const files = await this.fileRepo.count({ where: { pid: id } });
    if (files) throw new HttpException('分类下仍有素材，请先移空', HttpStatus.BAD_REQUEST);
    await this.catRepo.delete(id);
    return '删除成功';
  }

  async list(q: any) {
    const page = Math.max(1, Number(q.page || 1));
    const limit = Math.min(100, Number(q.limit || 20));
    const qb = this.fileRepo.createQueryBuilder('f');
    if (q.pid !== undefined && q.pid !== '' && q.pid !== '0') qb.andWhere('f.pid = :pid', { pid: Number(q.pid) });
    if (q.real_name) qb.andWhere('f.realName LIKE :rn', { rn: `%${q.real_name}%` });
    const [list, count] = await qb.orderBy('f.id', 'DESC').skip((page - 1) * limit).take(limit).getManyAndCount();
    return {
      list: list.map((f) => ({
        att_id: f.id, att_dir: f.url, satt_dir: f.url,
        att_type: f.type, pid: f.pid, real_name: f.realName,
        image_type: f.type === 'image' ? 'image/png' : '', module_type: 'local',
        scan_token: f.scanToken, created_at: f.createdAt,
      })),
      count,
    };
  }

  async upload(file: any, pid: number) {
    if (!file) throw new HttpException('未接收到文件', HttpStatus.BAD_REQUEST);
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXT.has(ext)) {
      throw new HttpException(`不支持的文件格式 ${ext || '(无扩展名)'}，仅允许：jpg / png / webp / gif / bmp / mp4 / webm / mov`, HttpStatus.BAD_REQUEST);
    }
    if ((file.size || 0) > MAX_UPLOAD_BYTES) {
      throw new HttpException('文件超过 10MB 上限', HttpStatus.BAD_REQUEST);
    }
    if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    // crypto 随机文件名: 旧命名(时间戳+6位弱随机)可被猜测遍历; 16位hex不可枚举
    const name = Date.now() + '_' + crypto.randomBytes(8).toString('hex') + ext;
    fs.writeFileSync(path.join(UPLOAD_DIR, name), file.buffer);
    const type = /^\.mp4|\.mov|\.webm$/.test(ext) ? 'video' : 'image';
    const row = await this.fileRepo.save(this.fileRepo.create({
      url: '/uploads/' + name, type, pid: Number(pid || 0),
      realName: file.originalname || name, scanToken: 0,
    }));
    return { att_id: row.id, url: row.url, real_name: row.realName };
  }

  async remove(id: number) {
    const f = await this.fileRepo.findOne({ where: { id } });
    if (!f) throw new HttpException('素材不存在', HttpStatus.BAD_REQUEST);
    const local = path.join(UPLOAD_DIR, path.basename(f.url));
    if (f.url.startsWith('/uploads/') && fs.existsSync(local)) fs.unlinkSync(local);
    await this.fileRepo.delete(id);
    return '删除成功';
  }
}

@Controller()
export class FileController {
  constructor(private svc: FileService) {}

  @Get('file/category')
  categories(@Query('all') all?: string) { return this.svc.categories(all); }

  @Post('file/category/save')
  saveCat(@Body() b: any) { return this.svc.saveCategory(b); }

  @Post('file/category/delete/:id')
  delCat(@Param('id') id: string) { return this.svc.deleteCategory(Number(id)); }

  @Get('file/file')
  list(@Query() q: any) { return this.svc.list(q); }

  @Post('file/upload')
  // multer limits: 请求体先整块进内存才轮到服务层校验——必须在拦截器层就限住(防超大请求打爆堆)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  upload(@UploadedFile() file: any, @Body('pid') pid: string) { return this.svc.upload(file, Number(pid || 0)); }

  @Post('file/file/delete/:id')
  remove(@Param('id') id: string) { return this.svc.remove(Number(id)); }
}

@Module({
  imports: [TypeOrmModule.forFeature([FileCategory, FileItem])],
  controllers: [FileController],
  providers: [FileService],
  exports: [FileService],
})
export class FileModule {}
