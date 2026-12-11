import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  UseInterceptors,
  UploadedFile,
  Req,
  Res,
  BadRequestException,
  ForbiddenException,
  UseGuards,
} from '@nestjs/common';
import { KnowledgeService } from './knowledge.service';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname, join } from 'path';
import * as fs from 'fs';
import { DataAgentService } from '../../features/knowledge-ingest/data-agent.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Throttle } from '@nestjs/throttler';

@UseGuards(JwtAuthGuard)
@Controller('api/v1/knowledge')
export class KnowledgeController {
  constructor(
    private readonly knowledgeService: KnowledgeService,
    private readonly dataAgentService: DataAgentService,
  ) {}

  private resolveTenantId(req: any): string {
    const isSuperadmin =
      req.user?.roles?.some((r: string) => r?.toLowerCase() === 'superadmin') ||
      req.user?.role?.toLowerCase() === 'superadmin';
    if (isSuperadmin) {
      const tenantId = req.query?.tenantId || req.body?.tenantId || req.user?.tenantId;
      if (!tenantId) {
        throw new ForbiddenException('Tenant context is required for knowledge access');
      }
      return tenantId as string;
    }
    if (!req.user?.tenantId) {
      throw new ForbiddenException(
        'Akses ditolak: Akun Anda tidak terhubung dengan tenant manapun',
      );
    }
    return req.user.tenantId;
  }

  @Get()
  async findAll(@Req() req: any) {
    const tenantId = this.resolveTenantId(req);
    return this.knowledgeService.findAll(tenantId);
  }

  @Get(':id/file')
  async downloadPrivateFile(
    @Param('id') id: string,
    @Req() req: any,
    @Res() res: any,
  ) {
    const tenantId = this.resolveTenantId(req);
    if (!tenantId) throw new ForbiddenException('Tenant context is required');
    const filePath = await this.knowledgeService.getPrivateFilePath(id, tenantId);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.sendFile(filePath);
  }

  @Post('text')
  async createText(
    @Req() req: any,
    @Body() body: { title: string; content: string },
  ) {
    const tenantId = this.resolveTenantId(req);
    if (!body.title || !body.content)
      throw new BadRequestException('title and content are required');
    return this.knowledgeService.createText(tenantId, body.title, body.content);
  }

  @Post('file')
  @Throttle({ default: { ttl: 60000, limit: 5 } })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: 50 * 1024 * 1024, // 50MB max untuk dokumen knowledge base
      },
      fileFilter: (req, file, cb) => {
        const ext = extname(file.originalname).toLowerCase().replace('.', '');
        // Harus selaras dengan KnowledgeService.processFile (termasuk gambar untuk OCR)
        const allowed = [
          'pdf', 'docx', 'doc', 'txt', 'xlsx', 'xls', 'csv',
          'jpg', 'jpeg', 'png', 'webp', 'bmp', 'tiff',
        ];
        if (allowed.includes(ext)) {
          cb(null, true);
        } else {
          cb(
            new BadRequestException(
              `Unsupported file format. Use PDF, DOCX, CSV, XLS, XLSX, TXT, or Image (JPG, JPEG, PNG, WEBP). Diterima: .${ext}`,
            ),
            false,
          );
        }
      },
    }),
  )
  async createFile(
    @Req() req: any,
    @UploadedFile() file: Express.Multer.File,
    @Body('title') title?: string,
  ) {
    const tenantId = this.resolveTenantId(req);
    if (!file) throw new BadRequestException('File is required');
    return this.knowledgeService.createFile(tenantId, file, title);
  }

  @Post('media')
  @Throttle({ default: { ttl: 60000, limit: 3 } })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: (req, file, cb) => {
          const uploadPath = join(process.cwd(), 'uploads');
          if (!fs.existsSync(uploadPath)) {
            fs.mkdirSync(uploadPath, { recursive: true });
          }
          cb(null, uploadPath);
        },
        filename: (req, file, cb) => {
          const uniqueSuffix =
            Date.now() + '-' + Math.round(Math.random() * 1e9);
          const ext = extname(file.originalname).toLowerCase();
          const cleanName = file.originalname
            .replace(/\.[^/.]+$/, '')
            .replace(/[^a-zA-Z0-9]/g, '_');
          const isVideo =
            file.mimetype.startsWith('video/') ||
            /\.(mov|mp4|mkv|avi|webm)$/i.test(file.originalname);
          const finalExt = isVideo ? '.mp4' : ext;
          cb(null, `${uniqueSuffix}-${cleanName}${finalExt}`);
        },
      }),
      limits: {
        fileSize: 300 * 1024 * 1024, // 300MB
      },
      fileFilter: (req, file, cb) => {
        const ext = extname(file.originalname).toLowerCase().replace('.', '');
        const allowed = [
          'jpg',
          'jpeg',
          'png',
          'webp',
          'mp4',
          'mov',
          'mkv',
          'avi',
          'webm',
          'pdf',
          'ogg',
          'mp3',
          'wav',
        ];
        if (allowed.includes(ext)) {
          cb(null, true);
        } else {
          cb(
            new BadRequestException(
              'Format file tidak didukung. Hanya gambar, video, audio, dan PDF yang diizinkan.',
            ),
            false,
          );
        }
      },
    }),
  )
  async uploadMedia(
    @Req() req: any,
    @UploadedFile() file: Express.Multer.File,
    @Body('name') name?: string,
    @Body('description') description?: string,
  ) {
    const tenantId = this.resolveTenantId(req);
    if (!file) throw new BadRequestException('File is required');
    return this.knowledgeService.createMedia(
      tenantId,
      file,
      name,
      description,
      req,
    );
  }

  @Put(':id')
  async update(
    @Param('id') id: string,
    @Req() req: any,
    @Body() body: { title: string; content: string },
  ) {
    const tenantId = this.resolveTenantId(req);
    if (!body.title || !body.content)
      throw new BadRequestException('title and content are required');
    return this.knowledgeService.update(id, tenantId, body.title, body.content);
  }

  @Delete(':id')
  async remove(@Param('id') id: string, @Req() req: any) {
    const tenantId = this.resolveTenantId(req);
    return this.knowledgeService.remove(id, tenantId);
  }

  @Post('split-text-preview')
  async previewSplitText(@Body() body: { content: string; title?: string }) {
    return this.knowledgeService.previewSplitRawText(body.content, body.title);
  }

  @Post(':id/split-preview')
  async previewSplit(@Param('id') id: string, @Req() req: any) {
    const tenantId = this.resolveTenantId(req);
    return this.knowledgeService.previewSplitKnowledge(id, tenantId);
  }

  @Post('move-to-siteplan')
  async moveToSiteplan(
    @Req() req: any,
    @Body()
    body: {
      groupId: string;
      title: string;
      category?: string;
      content: string;
      sourceKnowledgeId?: string;
    },
  ) {
    const tenantId = this.resolveTenantId(req);
    return this.knowledgeService.moveToSiteplan(tenantId, body);
  }

  @Post(':id/split-apply')
  async applySplit(
    @Param('id') id: string,
    @Req() req: any,
    @Body()
    body: {
      topics: {
        title: string;
        content: string;
        target?: 'knowledge' | 'siteplan';
        targetGroupId?: string;
        targetCategory?: string;
      }[];
      keepOriginal?: boolean;
    },
  ) {
    const tenantId = this.resolveTenantId(req);
    return this.knowledgeService.applySplitKnowledge(
      id,
      tenantId,
      body.topics,
      body.keepOriginal,
    );
  }

  @Post('sync-vector')
  async syncVectorKnowledge(@Req() req: any) {
    const tenantId = this.resolveTenantId(req);
    return this.dataAgentService.syncKnowledgeBase(tenantId);
  }
}
