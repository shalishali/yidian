import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, map } from 'rxjs';
import { Raw } from './index';

/** 统一响应包络：{"status":200,"msg":"success","data":…} */
@Injectable()
export class TransformInterceptor implements NestInterceptor {
  intercept(ctx: ExecutionContext, next: CallHandler): Observable<any> {
    return next.handle().pipe(
      map((data) => {
        if (data instanceof Raw) return data.payload;
        return { status: 200, msg: 'success', data: data === undefined ? null : data };
      }),
    );
  }
}
