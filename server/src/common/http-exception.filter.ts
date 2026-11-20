import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private logger = new Logger('Http');

  catch(exception: any, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body: any = exception.getResponse();
      const msg = typeof body === 'string' ? body : body?.message || exception.message;
      this.logger.warn(`${status} ${typeof msg === 'object' ? JSON.stringify(msg) : msg}`);
      res.status(200).json({ status, msg: typeof msg === 'object' ? msg[0] || JSON.stringify(msg) : msg });
      return;
    }
    this.logger.error(exception?.stack || exception);
    res.status(200).json({ status: 500, msg: '服务器内部错误：' + (exception?.message || '未知') });
  }
}
