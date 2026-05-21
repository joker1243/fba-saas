// Prisma Seed - 创建测试租户 + 三角色用户
// ⭐ 安全闸门: 默认禁止 seed - 必须 ALLOW_DEMO_SEED=true 且 NODE_ENV != production
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  // 双重闸门
  if (process.env.NODE_ENV === 'production') {
    console.error('❌ 生产环境禁止运行 seed (NODE_ENV=production)');
    console.error('如确实需要 - 改 NODE_ENV 后再跑');
    process.exit(1);
  }
  if (process.env.ALLOW_DEMO_SEED !== 'true') {
    console.error('❌ 默认禁止创建 demo 账号');
    console.error('如需创建 demo 账号 (admin@demo.com 等) - 设环境变量:');
    console.error('   ALLOW_DEMO_SEED=true npm run db:seed');
    process.exit(1);
  }
  
  console.log('⚠ 即将创建 demo 测试账号 (admin@demo.com / demo123 等)');
  console.log('⚠ 这些只用于开发/测试 - 生产前必须删除或改密!');
  console.log('🌱 Seeding database...');
  
  // 创建租户
  const tenant1 = await prisma.tenant.upsert({
    where: { id: 1 },
    update: {},
    create: { id: 1, name: '测试公司A (Demo)', plan: 'pro' },
  });
  
  // 三角色用户
  const passHash = await bcrypt.hash('demo123', 10);
  
  await prisma.user.upsert({
    where: { email: 'admin@demo.com' },
    update: {},
    create: { tenantId: tenant1.id, email: 'admin@demo.com', passwordHash: passHash, name: '管理员', role: 'admin' },
  });
  
  await prisma.user.upsert({
    where: { email: 'supervisor@demo.com' },
    update: {},
    create: { tenantId: tenant1.id, email: 'supervisor@demo.com', passwordHash: passHash, name: '主管', role: 'supervisor' },
  });
  
  await prisma.user.upsert({
    where: { email: 'operator@demo.com' },
    update: {},
    create: { tenantId: tenant1.id, email: 'operator@demo.com', passwordHash: passHash, name: '运营员', role: 'operator' },
  });
  
  console.log('✅ Seed complete. Login info:');
  console.log('   - admin@demo.com / demo123 (管理员)');
  console.log('   - supervisor@demo.com / demo123 (主管)');
  console.log('   - operator@demo.com / demo123 (运营员)');
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
