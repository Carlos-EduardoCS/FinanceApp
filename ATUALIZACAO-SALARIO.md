# Atualização: salário padrão em Meu perfil

- Meu perfil agora inclui Salário padrão (R$), salvo junto aos demais dados pessoais.
- Ao alterar o valor, o lançamento de salário do mês atual é corrigido sem duplicação. Sua data e a situação recebido/pendente são preservadas. Meses anteriores e outras entradas permanecem intactos.
- Se não houver salário no mês atual e o novo valor for positivo, uma entrada recebida é criada na data da edição. Zero remove somente o salário vinculado do mês atual.
- Salvar apenas o nome, a foto ou a aparência não cria nem altera recebimentos de salário. Não há geração automática de salários dos próximos meses.
- O bloco Caixa do mês saiu do resumo. Adicionar movimentação continua disponível no resumo e em Movimentações.
- Perfis antigos são compatíveis. O primeiro ajuste reconhece o lançamento existente. Se houver mais de um salário sem vínculo identificável no mês, o app pede que o lançamento específico seja corrigido em Movimentações. Salários gerados por recorrências são editados em Contas recorrentes.
- Backup e restauração preservam o salário padrão e sua referência ao lançamento.

## Aplicar

1. Extraia este pacote na pasta C:\Users\TECNICO_LADE\Documents\GitHub\FinanceApp, aceitando substituir os arquivos correspondentes. A atualização inclui o servidor e os arquivos da interface.
2. Execute npm.cmd test nessa pasta.
3. Execute npm.cmd run publish:prepare e publique a nova pasta gerada com o mesmo comando Vercel usado anteriormente. Não reutilize uma pasta de publicação antiga.
4. Abra o site atualizado e pressione Ctrl + F5.

Não é necessário executar migrações de banco para esta alteração. O novo campo é opcional nos registros financeiros existentes. O pacote não inclui credenciais, bancos de dados, configurações privadas, alterações no wallpaper nem dependências.

## Validação em 7 de outubro de 2026

119 testes automáticos passaram numa cópia isolada do projeto, sem acessar os dados reais. Inclui correção em centavos, valores inválidos, duplicidade, salário zero, meses anteriores, recebimentos pendentes, backup, login, persistência na API, sincronização e conflitos de revisão. A versão do site principal não foi alterada automaticamente.
